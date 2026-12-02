import { randomUUID } from 'node:crypto';
import {
  APICallError,
  convertToModelMessages,
  pruneMessages,
  RetryError,
  stepCountIs,
  StreamProviderError,
  tool as sdkTool,
  toUIMessageStream,
  ToolLoopAgent,
} from 'ai';
import type {
  InferUIMessageChunk,
  LanguageModel,
  ModelMessage,
  TextStreamPart,
  ToolSet,
  UIMessage,
} from 'ai';
import { z } from 'zod';
import type {
  LaneErrorBody,
  LaneMessage,
  LaneMessageMetadata,
  LaneModelInfo,
  LaneStep,
  ModelRef,
} from '@lane/lane-protocol';
import { stripCompaction } from './compaction';
import { makeQuestionTool, type AskForm } from './forms';
import { makeFileTools, type KernelTool } from './tools';

/** SYSTEM 指令与错误分类放这里，server.ts 只做 HTTP/存储，不接触 AI 细节。 */
export const SYSTEM =
  '你是 Lane，运行在用户本地工作区的编程助手。用中文回答，修改文件前先读取相关代码。';

// 失败体只回传脱敏文案，绝不带原始错误文本或堆栈。
export const UPSTREAM_FAILURE: LaneErrorBody = {
  code: 'upstream',
  message: '模型调用失败',
  retryable: true,
};
export const INTERNAL_FAILURE: LaneErrorBody = {
  code: 'internal',
  message: '运行失败',
  retryable: false,
};

/**
 * 失败分类：API 调用与 provider 流错误属于上游（可重试）；重试耗尽看最后一轮；
 * 其余（模型契约、内部处理异常）属于内部（不可重试）。
 */
function classifyFailure(error: unknown): LaneErrorBody {
  if (APICallError.isInstance(error) || StreamProviderError.isInstance(error)) {
    return UPSTREAM_FAILURE;
  }
  if (RetryError.isInstance(error)) return classifyFailure(error.lastError);
  return INTERNAL_FAILURE;
}

/** 单轮最多模型 step 数；达到后停止并给用户一条 system 提示。 */
const MAX_STEPS = 24;

/** 输出上限：部分 OpenAI 兼容网关不传 max_tokens 时只给 1–2 个 token，必须显式设置。 */
export function outputBudget(limit: LaneModelInfo['limit']): number {
  return Math.max(1024, Math.min(limit.output || 8192, 8192));
}

/** 最终回复的结构化对象：正文 + 改动文件 + 后续步骤。 */
export const AgentOutput = z.object({
  message: z.string(),
  filesChanged: z.array(z.string()),
  nextSteps: z.array(z.string()).optional(),
});
export type AgentOutputType = z.infer<typeof AgentOutput>;

/** 内核工具包成 AI SDK 工具；审批不再走桥，由 agent 的 toolApproval 统一配置。 */
export function buildAgentTools(tools: Record<string, KernelTool>): ToolSet {
  const out: ToolSet = {};
  for (const [name, t] of Object.entries(tools)) {
    out[name] = sdkTool({
      description: t.description,
      inputSchema: t.schema,
      execute: (input, options) =>
        t.execute(input, {
          toolCallId: options?.toolCallId,
          abortSignal: options?.abortSignal,
        }),
    });
  }
  return out;
}

export type PermissionMode = 'read-only' | 'workspace' | 'full';

/**
 * read-only：write/bash 都审批；workspace：工作区内 write 免审批，bash 仍审批；
 * full：全部免审批。read/grep/glob 本身 requiresPermission=false。
 */
function approvalConfig(
  tools: Record<string, KernelTool>,
  mode: PermissionMode
): Record<string, 'user-approval'> {
  const approval: Record<string, 'user-approval'> = {};
  for (const [name, t] of Object.entries(tools)) {
    if (!t.requiresPermission || mode === 'full') continue;
    if (mode === 'workspace' && name === 'write') continue;
    approval[name] = 'user-approval';
  }
  return approval;
}

/** 透传模型流，并在每步第一个 text/reasoning delta 时记录 firstToken。 */
function mergeTextStream(
  result: {
    stream: AsyncIterable<TextStreamPart<ToolSet>> & ReadableStream<TextStreamPart<ToolSet>>;
  },
  onDelta: (step: number) => void,
  onStreamError: (error: unknown) => void
): ReadableStream<TextStreamPart<ToolSet>> {
  let step = -1;
  let sawToken = false;
  return new ReadableStream<TextStreamPart<ToolSet>>({
    async start(controller) {
      try {
        for await (const part of result.stream) {
          if (part.type === 'error') onStreamError(part.error);
          if (part.type === 'start-step') {
            step += 1;
            sawToken = false;
          }
          if ((part.type === 'text-delta' || part.type === 'reasoning-delta') && !sawToken) {
            sawToken = true;
            onDelta(step);
          }
          controller.enqueue(part);
        }
        controller.close();
      } catch (error) {
        onStreamError(error);
        controller.error(error);
      }
    },
  });
}

export type ChatRun = {
  /** UI message chunk 流，交给 createUIMessageStreamResponse 消费。 */
  stream: ReadableStream<InferUIMessageChunk<UIMessage>>;
  /** 折叠完成的完整消息列表（历史 + 本轮 assistant，含 parts 与 metadata.output/error）；中断时为 undefined。 */
  messages: Promise<LaneMessage[] | undefined>;
};

export type RunChatInput = {
  sessionID: string;
  model: LanguageModel;
  modelRef: ModelRef;
  modelInfo: LaneModelInfo;
  root: string;
  /** 完整 UIMessage 历史（含本轮 user 消息）。 */
  messages: LaneMessage[];
  /** SYSTEM 之后的指令正文，按顺序拼进 instructions。 */
  instructions: string[];
  /** 配置来源路径，写进 instructions 方便模型知道当前配置在哪。 */
  configPaths?: string[];
  /** 技能目录，写进 instructions 方便模型知道技能在哪。 */
  skillsRoot?: string;
  agentID?: string;
  permissionMode?: PermissionMode;
  context?: string[];
  compaction?: { reason: 'auto' | 'overflow'; before: number; after: number };
  askForm?: AskForm;
  onError?: (error: unknown) => void;
  abortSignal?: AbortSignal;
};

function finishText(reason: unknown): string | undefined {
  if (typeof reason === 'string') return reason;
  if (reason && typeof reason === 'object' && 'unified' in reason) {
    const unified = (reason as { unified?: unknown }).unified;
    return typeof unified === 'string' ? unified : undefined;
  }
  return undefined;
}

/** /v1/chat 的唯一运行入口：装配模型/工具/审批，跑 agent 并返回 UI stream 与折叠后的 assistant。 */
export async function runChat(input: RunChatInput): Promise<ChatRun> {
  const fileTools = makeFileTools(input.root);
  const kernelTools: Record<string, KernelTool> = { ...fileTools };
  if (input.askForm) {
    kernelTools.question = makeQuestionTool(input.sessionID, input.askForm);
  }
  const tools = buildAgentTools(kernelTools);
  const steps: LaneStep[] = [];
  const context = input.context ?? ['system', ...(input.agentID ? [`agent:${input.agentID}`] : [])];
  const created = Date.now();

  const markFirstToken = (streamStep: number) => {
    const index = streamStep >= 0 ? streamStep : steps.length - 1;
    const step = steps[index];
    if (step && step.firstToken === undefined) step.firstToken = Date.now();
  };

  const budget = Math.max(
    0,
    input.modelInfo.limit.context -
      Math.max(16_000, Math.floor(input.modelInfo.limit.context * 0.15))
  );

  const { messages: plainMessages, summary } = stripCompaction(input.messages);
  const agent = new ToolLoopAgent({
    model: input.model,
    instructions: [
      SYSTEM,
      `当前推理强度：${
        input.modelInfo.reasoningEffort === 'high'
          ? '高'
          : input.modelInfo.reasoningEffort === 'medium'
            ? '中'
            : input.modelInfo.reasoningEffort === 'low'
              ? '低'
              : '默认'
      }。`,
      ...(input.configPaths?.length
        ? [`配置文件路径：\n${input.configPaths.map((path) => `- ${path}`).join('\n')}`]
        : []),
      ...(input.skillsRoot ? [`技能目录：${input.skillsRoot}`] : []),
      ...(summary ? [`## 之前的对话摘要\n${summary}`] : []),
      ...input.instructions,
    ].join('\n\n'),
    tools,
    stopWhen: stepCountIs(MAX_STEPS),
    maxRetries: 0,
    maxOutputTokens: outputBudget(input.modelInfo.limit),
    toolApproval: approvalConfig(fileTools, input.permissionMode ?? 'read-only'),
    prepareStep: ({ messages }) => {
      if (JSON.stringify(messages).length / 2 <= budget) return undefined;
      return {
        messages: pruneMessages({
          messages: messages as ModelMessage[],
          reasoning: 'all',
          // toolCalls: 'before-last-3-messages',
          toolCalls: [
            { type: 'before-last-message', tools: ['read'] },
            { type: 'all', tools: ['grep', 'glob'] },
          ],
          emptyMessages: 'remove',
        }),
      };
    },
  });
  const history = await convertToModelMessages(plainMessages);
  const result = await agent.stream({
    messages: history,
    abortSignal: input.abortSignal,
    ...(input.modelInfo.reasoningEffort
      ? {
          providerOptions: {
            openaiCompatible: { reasoningEffort: input.modelInfo.reasoningEffort },
          },
        }
      : {}),
    onStepStart: ({ stepNumber }) => {
      steps[stepNumber] = {
        index: stepNumber,
        started: Date.now(),
        tokens: { input: 0, output: 0, total: 0 },
        cost: 0,
      };
    },
    onStepFinish: (step) => {
      const usage = step.usage;
      const tokens = {
        input: usage.inputTokens ?? 0,
        output: usage.outputTokens ?? 0,
        total: usage.totalTokens ?? 0,
      };
      steps[step.stepNumber] = {
        ...(steps[step.stepNumber] ?? { index: step.stepNumber, started: Date.now() }),
        ended: Date.now(),
        finish: finishText(step.finishReason),
        tokens,
        cost:
          (tokens.input / 1_000_000) * input.modelInfo.cost.input +
          (tokens.output / 1_000_000) * input.modelInfo.cost.output,
      };
    },
  });

  let resolveMessages!: (m: LaneMessage[] | undefined) => void;
  const messagesPromise = new Promise<LaneMessage[] | undefined>((resolve) => {
    resolveMessages = resolve;
  });

  const hitStepLimit = (): boolean =>
    steps.length >= MAX_STEPS && steps[steps.length - 1]?.finish === 'tool-calls';
  const metadata = (): LaneMessageMetadata => ({
    created,
    model: input.modelRef,
    ...(input.agentID ? { agent: input.agentID } : {}),
    context,
    ...(input.compaction ? { compaction: input.compaction } : {}),
    ...(hitStepLimit() ? { stoppedByLimit: true } : {}),
    steps: steps.filter(Boolean),
  });

  const stream = toUIMessageStream({
    stream: mergeTextStream(result, markFirstToken, (error) => input.onError?.(error)),
    // originalMessages 让补发审批的续轮把工具调用补到既有 assistant 上，避免 tool-result 找不到归属。
    originalMessages: input.messages,
    generateMessageId: () => randomUUID(),
    messageMetadata: ({ part }) => {
      if (part.type === 'start') return metadata();
      if (part.type === 'finish') return metadata();
      return undefined;
    },
    onError: () => '模型调用失败',
    onEnd: async ({ messages, responseMessage, outcome, isAborted, isCancelled }) => {
      const next: LaneMessageMetadata = metadata();
      if (outcome.status === 'failed') next.error = classifyFailure(outcome.error);
      const stoppedByLimit = !isAborted && !isCancelled && hitStepLimit();
      if (stoppedByLimit) next.stoppedByLimit = true;
      responseMessage.metadata = { ...(responseMessage.metadata ?? next), ...next };
      if (isAborted || isCancelled) {
        resolveMessages(undefined);
        return;
      }
      const finalMessages = messages as unknown as LaneMessage[];
      if (stoppedByLimit) {
        finalMessages.push({
          id: randomUUID(),
          role: 'system',
          metadata: { created: Date.now(), kind: 'notice' },
          parts: [
            {
              type: 'text',
              text: `已达到单轮步数上限，本轮已停止。回复“继续”可以接着处理。`,
            },
          ],
        });
      }
      resolveMessages(finalMessages);
    },
  });

  return { stream, messages: messagesPromise };
}
