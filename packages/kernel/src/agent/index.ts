import { randomUUID } from 'node:crypto';
import {
  APICallError,
  convertToModelMessages,
  experimental_createSteering,
  generateText,
  getToolName,
  hasToolCall,
  isDynamicToolUIPart,
  isToolUIPart,
  pruneMessages,
  RetryError,
  stepCountIs,
  StreamProviderError,
  streamText,
  tool as sdkTool,
  toUIMessageStream,
  ToolLoopAgent,
} from 'ai';
import type {
  InferUIMessageChunk,
  LanguageModel,
  ModelMessage,
  Experimental_Steering,
  StopCondition,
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
import { ViewDescriptorSchema } from '@lane/lane-protocol';
import { resolveAgent } from './agents';
import { builtinSkillText } from './builtinSkills';
import {
  compactHistory,
  estimateTokens,
  isContextOverflow,
  shouldCompact,
  stripCompaction,
} from './compaction';
import { readInstructions, type LaneConfig } from '../config';
import type { AskForm } from '../tools/forms';
import { catalog, defaultModelRef, selectModel, type ModelResolver } from './models';
import { SkillNotFoundError } from './skills';
import type { ResolvedSkill } from '@lane/lane-plugin';
import type { KernelTool } from '../tools';
import { isDeepSeekBaseURL } from '../tools/websearch';
import type { KernelViewDefinition, ToolRuntimeContext } from '@lane/lane-plugin';

/** SYSTEM 指令与错误分类放这里，server.ts 只做 HTTP/存储，不接触 AI 细节。 */
export const SYSTEM = `You are Lane, a coding assistant running in the user's local workspace. Help the user inspect code, run commands, and modify files.

Rules:
- File links (important): whenever your final reply mentions a local file or directory, write it as a Markdown link, e.g. [结账单20260922.md](结账单20260922.md). Do not leave paths as plain text or inline code only. Use a path relative to the workspace root (absolute paths are fine), put the bare path as the link target, and do not add #L12 line anchors. This applies to the chat reply only; never edit file contents just to satisfy it.
- Read the relevant code before modifying files; confirm the path and complete content before writing.
- Prefer grep / glob for searching file contents or listing files by pattern; do not reimplement them with bash.
- Use web_search when the answer depends on current information from the web; cite the URLs it returns.
- Use edit for targeted changes to existing files; use write only for new files or full rewrites.
- Use bash for build, test, and version-control commands; commands run in the workspace root.
- Use the question tool when you need the user to choose an option or provide more information.
- Never fabricate file contents, command output, or results; rely on actual tool results.
- Answer in Simplified Chinese unless the user asks for another language. Be concise and lead with the conclusion; show clear file paths when working with files.
- Only make the changes the current task requires; do not touch unrelated code.`;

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

/** dev 模式把上游原始错误带给渲染端；生产路径仍用脱敏文案。 */
function errorMessage(error: unknown): string {
  if (APICallError.isInstance(error)) {
    const body = error.responseBody?.trim();
    return body ? `${error.message}\n${body.slice(0, 2000)}` : error.message;
  }
  return error instanceof Error ? error.message : String(error);
}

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
  /** Exa API key；不传时读 EXA_API_KEY，再没有就走免注册免费层。 */
  webSearchKey?: string;
  /** 官方 DeepSeek provider 的 key；有值时用 DeepSeek 独立 Search API。 */
  deepseekSearchKey?: string;
  /** 单轮最多模型 step 数；不传表示不限制（模型不再调用工具即结束）。 */
  maxSteps?: number;
  agentID?: string;
  context?: string[];
  compaction?: { reason: 'auto' | 'overflow'; before: number; after: number };
  askForm?: AskForm;
  /** 静态工具；测试/直接调用可用。 */
  tools?: Record<string, KernelTool>;
  /** 按本轮运行上下文解析插件工具；服务端用它提供文件/搜索/shell/web 工具。 */
  toolResolver?: (context: ToolRuntimeContext) => Record<string, KernelTool>;
  /** 已注册的视图定义；描述符落库前用它校验 kind/version/props。 */
  viewDefinitions?: KernelViewDefinition[];
  /** 插件策略判断某个工具本次是否需要审批；缺省时 requiresPermission=true 就审批。 */
  requiresApproval?: (tool: KernelTool) => boolean;
  onError?: (error: unknown) => void;
  abortSignal?: AbortSignal;
  /** 运行中追问；在下个 step 边界注入。 */
  steering?: Experimental_Steering;
  /** dev 模式：失败时把上游原始错误写进流，方便排查。 */
  dev?: boolean;
};

function finishText(reason: unknown): string | undefined {
  if (typeof reason === 'string') return reason;
  if (reason && typeof reason === 'object' && 'unified' in reason) {
    const unified = (reason as { unified?: unknown }).unified;
    return typeof unified === 'string' ? unified : undefined;
  }
  return undefined;
}

/**
 * 中断时可能留下没有结果的工具调用；这类 part 发给模型会让上游拒绝整段历史。
 * 保留有最终结果或审批响应的 part，过滤后没有内容的 assistant 消息直接丢掉。
 */
function withoutIncompleteTools(messages: LaneMessage[]): LaneMessage[] {
  return messages.flatMap((message) => {
    if (message.role !== 'assistant') return [message];
    const parts = message.parts.filter((part) => {
      if (!isToolUIPart(part) && !isDynamicToolUIPart(part)) return true;
      return (
        part.state === 'output-available' ||
        part.state === 'output-error' ||
        part.state === 'output-denied' ||
        part.state === 'approval-responded'
      );
    });
    if (parts.length === message.parts.length) return [message];
    const hasContent = parts.some(
      (part) =>
        part.type === 'text' ||
        part.type === 'reasoning' ||
        part.type === 'steering-message' ||
        isToolUIPart(part) ||
        isDynamicToolUIPart(part)
    );
    return hasContent ? [{ ...message, parts }] : [];
  });
}

/**
 * 把插件工具的 presenter 结果写进 tool part 的 toolMetadata，随消息落库。
 * 描述符统一过 schema；presenter 抛错或产物不合法只跳过，不影响本轮结果。
 */
function attachToolViews(
  messages: LaneMessage[],
  tools: Record<string, KernelTool>,
  definitions: KernelViewDefinition[]
): void {
  const byKind = new Map(definitions.map((definition) => [definition.kind, definition]));
  for (const message of messages) {
    if (message.role !== 'assistant') continue;
    for (const part of message.parts) {
      if (!isToolUIPart(part) && !isDynamicToolUIPart(part)) continue;
      const present = tools[getToolName(part)]?.present;
      if (!present) continue;
      let produced: unknown;
      try {
        produced = present(part.input, part.state === 'output-available' ? part.output : undefined);
      } catch {
        continue;
      }
      const parsed = ViewDescriptorSchema.array().safeParse(produced ?? []);
      if (!parsed.success) continue;
      // kind/version 必须已注册，props 必须通过对应 schema；坏描述符只跳过自己。
      const views = parsed.data.filter((view) => {
        const definition = byKind.get(view.kind);
        return (
          definition &&
          definition.version === view.version &&
          definition.propsSchema.safeParse(view.props).success
        );
      });
      if (views.length === 0) continue;
      // AI SDK 的 toolMetadata 类型是 JSONObject；描述符来自 JSON 输入，可安全写入。
      const partMeta = part as { toolMetadata?: Record<string, unknown> };
      partMeta.toolMetadata = { ...(partMeta.toolMetadata ?? {}), laneViews: views };
    }
  }
}

/** /v1/chat 的唯一运行入口：装配模型/工具/审批，跑 agent 并返回 UI stream 与折叠后的 assistant。 */
export async function runChat(input: RunChatInput): Promise<ChatRun> {
  const kernelTools: Record<string, KernelTool> = {};
  // 插件工具按本轮上下文解析；静态工具最后合并，便于测试覆盖。
  const resolved = input.toolResolver?.({
    root: input.root,
    sessionID: input.sessionID,
    webSearchKey: input.webSearchKey,
    deepseekSearchKey: input.deepseekSearchKey,
    askForm: input.askForm,
  });
  Object.assign(kernelTools, resolved, input.tools);
  const requiresApproval =
    input.requiresApproval ?? ((tool: KernelTool) => tool.requiresPermission);
  const toolApproval: Record<string, 'user-approval'> = {};
  for (const [name, tool] of Object.entries(kernelTools)) {
    if (requiresApproval(tool)) toolApproval[name] = 'user-approval';
  }
  const tools = buildAgentTools(kernelTools);
  // 卡片类工具（endsTurn）调用后直接结束本轮，不再产生重复的收尾文本。
  const endingTools = Object.values(kernelTools)
    .filter((tool) => tool.endsTurn)
    .map((tool) => tool.name);
  const endsWithTool = endingTools.length > 0 ? hasToolCall(...endingTools) : undefined;
  let endedByTurn = false;
  const stopWhen: Array<StopCondition<ToolSet>> = [];
  if (input.maxSteps) stopWhen.push(stepCountIs(input.maxSteps));
  if (endsWithTool) {
    stopWhen.push((args) => {
      const stop = endsWithTool(args);
      if (typeof stop === 'boolean') {
        endedByTurn = stop;
        return stop;
      }
      return stop.then((value) => {
        endedByTurn = value;
        return value;
      });
    });
  }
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

  const { messages: compacted, summary } = stripCompaction(input.messages);
  // system notice 只是给用户的提示，history 里存在但不能作为模型 system 消息发送。
  const plainMessages = withoutIncompleteTools(
    compacted.filter(
      (message) => !(message.role === 'system' && message.metadata?.kind === 'notice')
    )
  );
  const agent = new ToolLoopAgent({
    model: input.model,
    instructions: [
      SYSTEM,
      `Reasoning effort: ${input.modelInfo.reasoningEffort ?? 'default'}.`,
      ...(input.configPaths?.length
        ? [`Config files:\n${input.configPaths.map((path) => `- ${path}`).join('\n')}`]
        : []),
      ...(input.skillsRoot ? [`Skills directory: ${input.skillsRoot}`] : []),
      `Workspace root: ${input.root}`,
      ...(summary ? [`## Previous conversation summary\n${summary}`] : []),
      ...input.instructions,
    ].join('\n\n'),
    tools,
    stopWhen: stopWhen.length > 0 ? stopWhen : () => false,
    maxRetries: 0,
    maxOutputTokens: outputBudget(input.modelInfo.limit),
    toolApproval,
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
    ...(input.steering ? { experimental_steering: input.steering } : {}),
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
    !endedByTurn &&
    input.maxSteps !== undefined &&
    steps.length >= input.maxSteps &&
    steps[steps.length - 1]?.finish === 'tool-calls';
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
    onError: (error) => (input.dev ? errorMessage(error) : '模型调用失败'),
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
      attachToolViews(finalMessages, kernelTools, input.viewDefinitions ?? []);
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

export type Summarizer = (input: {
  model: LanguageModel;
  prompt: string;
  signal?: AbortSignal;
}) => Promise<string>;

/** 运行中追问的持有者；overflow 重试会换新对象，服务端通过它拿到当前 generation 的 Steering。 */
export type SteeringHolder = { current: Experimental_Steering };

export type StartChatInput = {
  sessionID: string;
  config: LaneConfig;
  location: string;
  messages: LaneMessage[];
  modelRef?: ModelRef;
  agentID?: string;
  skillIDs: string[];
  instructionPaths: string[];
  configPaths: string[];
  skillsRoot: string;
  /** 插件模型适配器解析出的模型。 */
  resolveModel?: ModelResolver;
  summarize?: Summarizer;
  askForm?: AskForm;
  /** 静态工具；测试/直接调用可用。 */
  tools?: Record<string, KernelTool>;
  /** 动态工具：按本轮运行上下文解析插件工具。 */
  toolResolver?: (context: ToolRuntimeContext) => Record<string, KernelTool>;
  /** 已注册的视图定义；随本轮消息校验视图描述符。 */
  viewDefinitions?: KernelViewDefinition[];
  /** 插件策略判断某个工具本次是否需要审批。 */
  requiresApproval?: (tool: KernelTool) => boolean;
  /** 插件技能来源解析技能正文；没有来源时非空技能请求会失败。 */
  resolveSkills?: (ids: string[], root: string) => Promise<ResolvedSkill[]>;
  abortSignal: AbortSignal;
  /** 压缩后把新历史写回存储。 */
  persistHistory: (messages: LaneMessage[]) => void | Promise<void>;
  /** 运行中追问；服务端持有，overflow 重试时会更新 current。 */
  steering?: SteeringHolder;
  /** dev 模式：失败时展示上游原始错误。 */
  dev?: boolean;
};

export type ChatSetupFailure = {
  status: number;
  code: LaneErrorBody['code'];
  message: string;
  retryable: boolean;
};

export type StartChatResult =
  { ok: true; run: ChatRun; history: LaneMessage[] } | { ok: false; failure: ChatSetupFailure };

const failure = (
  status: number,
  code: LaneErrorBody['code'],
  message: string,
  retryable = false
): StartChatResult => ({ ok: false, failure: { status, code, message, retryable } });

/** 解析角色/模型/技能、组装 instructions，并处理压缩与上游超长重试。 */
export async function startChat(input: StartChatInput): Promise<StartChatResult> {
  const steering = input.steering ?? { current: experimental_createSteering() };
  const agent = resolveAgent(input.config, input.agentID);
  if (input.agentID && !agent) {
    return failure(400, 'invalid-request', '角色不存在');
  }

  const ref = input.modelRef ?? agent?.model ?? defaultModelRef(input.config, agent);
  const entry = selectModel(catalog(input.config), ref);
  if (!entry) {
    return ref
      ? failure(400, 'invalid-request', '模型不存在')
      : failure(500, 'internal', '没有可用模型');
  }
  const info = entry.info;
  const deepseekSearchKey = isDeepSeekBaseURL(entry.baseURL) ? entry.apiKey : undefined;
  const model = input.resolveModel?.(entry, { dev: input.dev });
  if (!model) {
    return ref
      ? failure(400, 'invalid-request', '模型不可用')
      : failure(500, 'internal', '没有可用模型');
  }
  // 闭包里的 startRun 需要确定类型，先收窄成非 undefined 的别名。
  const languageModel: LanguageModel = model;

  let skills: ResolvedSkill[];
  try {
    if (input.skillIDs.length > 0 && !input.resolveSkills) {
      return failure(500, 'internal', '技能来源不可用');
    }
    skills = input.resolveSkills ? await input.resolveSkills(input.skillIDs, input.skillsRoot) : [];
  } catch (error) {
    if (error instanceof SkillNotFoundError) {
      return failure(400, 'invalid-request', error.message);
    }
    throw error;
  }

  const identity = await readInstructions(input.instructionPaths);
  const instructions = [
    ...identity,
    ...(agent?.system ? [agent.system] : []),
    ...skills.map((skill) => `## Skill: ${skill.name}\n${skill.text}`),
  ];
  const context = [
    'system',
    ...identity.map((_text, index) => `identity:${index + 1}`),
    ...(input.agentID ? [`agent:${input.agentID}`] : []),
    ...(entry.info.reasoningEffort ? [`reasoning:${entry.info.reasoningEffort}`] : []),
    ...skills.map((skill) => `skill:${skill.id}`),
  ];

  const summarize =
    input.summarize ??
    (async ({ model: languageModel, prompt, signal }) =>
      (
        await generateText({
          model: languageModel,
          prompt,
          maxOutputTokens: outputBudget(entry.info.limit),
          abortSignal: signal,
        })
      ).text);
  const compact = async (
    messages: LaneMessage[],
    reason: 'auto' | 'overflow'
  ): Promise<{ messages: LaneMessage[]; before: number; after: number }> => {
    const result = await compactHistory({
      messages,
      instructions,
      reason,
      summarize: (prompt, signal) => summarize({ model, prompt, signal }),
      signal: input.abortSignal,
    });
    await input.persistHistory(result.messages);
    return result;
  };

  let history = input.messages;
  let compactionInfo: { reason: 'auto' | 'overflow'; before: number; after: number } | undefined;
  if (shouldCompact(estimateTokens(history, instructions), entry.info.limit)) {
    const result = await compact(history, 'auto');
    history = result.messages;
    compactionInfo = { reason: 'auto', before: result.before, after: result.after };
  }

  let lastError: unknown;
  function startRun(
    messages: LaneMessage[],
    compaction: { reason: 'auto' | 'overflow'; before: number; after: number } | undefined,
    runSteering: Experimental_Steering
  ): Promise<ChatRun> {
    return runChat({
      sessionID: input.sessionID,
      model: languageModel,
      modelRef: { providerID: info.provider, id: info.id },
      modelInfo: info,
      root: input.location,
      messages,
      instructions,
      configPaths: input.configPaths,
      skillsRoot: input.skillsRoot,
      webSearchKey: input.config.exaApiKey,
      deepseekSearchKey,
      maxSteps: agent?.steps,
      agentID: input.agentID,
      context,
      ...(compaction ? { compaction } : {}),
      askForm: input.askForm,
      tools: input.tools,
      toolResolver: input.toolResolver,
      viewDefinitions: input.viewDefinitions,
      requiresApproval: input.requiresApproval,
      onError: (error) => {
        lastError = error;
      },
      abortSignal: input.abortSignal,
      steering: runSteering,
      dev: input.dev,
    });
  }

  let run: ChatRun;
  try {
    run = await startRun(history, compactionInfo, steering.current);
    const reader = run.stream.getReader();
    const buffered: unknown[] = [];
    let overflow = false;
    // 本地 token 估算可能偏小，上游仍会拒绝超长上下文。先探测流的前缀：
    // 模型还没输出内容就报 context overflow 时，压缩历史后重跑；否则原样放行。
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      // 正常路径要把已读的 chunk 拼回去，不能丢开头。
      buffered.push(value);
      const type = (value as { type?: string }).type;
      // error chunk 里的文案已脱敏，真实原因在 onError 记录的 lastError 里。
      if (type === 'error' && isContextOverflow(lastError)) {
        overflow = true;
        break;
      }
      // start / start-step 只是元数据；出现真实内容说明本轮正常，停止探测。
      if (type !== 'start' && type !== 'start-step') break;
    }
    if (overflow) {
      // 已缓冲的 start 直接丢弃，压缩后重新跑一轮。
      await reader.cancel();
      const result = await compact(history, 'overflow');
      history = result.messages;
      compactionInfo = { reason: 'overflow', before: result.before, after: result.after };
      lastError = undefined;
      // Steering 对象只能用于一次 generation；重试必须换新的，服务端同步更新 holder。
      steering.current = experimental_createSteering();
      run = await startRun(history, compactionInfo, steering.current);
    } else {
      // 把探测时读走的 chunk 接回前面，再继续转发剩余流，客户端仍能实时收到完整流。
      const prefixed = new ReadableStream({
        async start(controller) {
          for (const chunk of buffered) controller.enqueue(chunk);
          try {
            for (;;) {
              const { done, value } = await reader.read();
              if (done) break;
              controller.enqueue(value);
            }
            controller.close();
          } catch (error) {
            controller.error(error);
          }
        },
      });
      run = { ...run, stream: prefixed as typeof run.stream };
    }
  } catch {
    const failed = input.abortSignal.aborted ? INTERNAL_FAILURE : UPSTREAM_FAILURE;
    return failure(500, failed.code, failed.message, failed.retryable);
  }

  return { ok: true, run, history };
}

export type GenerateInput = {
  config: LaneConfig;
  modelRef?: ModelRef;
  agentID?: string;
  prompt: string;
  system?: string;
  /** 内置技能 id（如 create-skill），正文拼进 system。 */
  skill?: string;
  /** 插件模型适配器解析出的模型。 */
  resolveModel?: ModelResolver;
  /** dev 模式：失败时展示上游原始错误。 */
  dev?: boolean;
};

/** 解析角色/模型/system；非流式生成和流式生成共用。 */
function resolveGenerate(
  input: GenerateInput
):
  | { ok: true; model: LanguageModel; limit: LaneModelInfo['limit']; system?: string }
  | { ok: false; failure: ChatSetupFailure } {
  const agent = resolveAgent(input.config, input.agentID);
  if (input.agentID && !agent) {
    return {
      ok: false,
      failure: { status: 400, code: 'invalid-request', message: '角色不存在', retryable: false },
    };
  }
  const builtin = input.skill ? builtinSkillText(input.skill) : undefined;
  if (input.skill && !builtin) {
    return {
      ok: false,
      failure: {
        status: 400,
        code: 'invalid-request',
        message: '内置技能不存在',
        retryable: false,
      },
    };
  }
  const ref = input.modelRef ?? agent?.model ?? defaultModelRef(input.config, agent);
  const entry = selectModel(catalog(input.config), ref);
  if (!entry) {
    return {
      ok: false,
      failure: ref
        ? { status: 400, code: 'invalid-request', message: '模型不存在', retryable: false }
        : { status: 500, code: 'internal', message: '没有可用模型', retryable: false },
    };
  }
  const model = input.resolveModel?.(entry, { dev: input.dev });
  if (!model) {
    return {
      ok: false,
      failure: ref
        ? { status: 400, code: 'invalid-request', message: '模型不可用', retryable: false }
        : { status: 500, code: 'internal', message: '没有可用模型', retryable: false },
    };
  }
  const system = [input.system, agent?.system, builtin]
    .filter((value): value is string => typeof value === 'string' && value.length > 0)
    .join('\n\n');
  return {
    ok: true,
    model,
    limit: entry.info.limit,
    ...(system ? { system } : {}),
  };
}

export async function generateTextFor(
  input: GenerateInput
): Promise<{ ok: true; text: string } | { ok: false; failure: ChatSetupFailure }> {
  const setup = resolveGenerate(input);
  if (!setup.ok) return setup;
  const result = await generateText({
    model: setup.model,
    prompt: input.prompt,
    ...(setup.system ? { system: setup.system } : {}),
    maxOutputTokens: outputBudget(setup.limit),
    abortSignal: AbortSignal.timeout(60_000),
  });
  return { ok: true, text: result.text };
}

/** 流式文本生成（存技能弹窗的 AI 重写），返回 UI message stream。 */
export async function streamGenerateFor(
  input: GenerateInput & { abortSignal?: AbortSignal }
): Promise<
  | { ok: true; stream: ReadableStream<InferUIMessageChunk<UIMessage>> }
  | { ok: false; failure: ChatSetupFailure }
> {
  const setup = resolveGenerate(input);
  if (!setup.ok) return setup;
  const result = streamText({
    model: setup.model,
    prompt: input.prompt,
    ...(setup.system ? { system: setup.system } : {}),
    maxOutputTokens: outputBudget(setup.limit),
    ...(input.abortSignal ? { abortSignal: input.abortSignal } : {}),
  });
  return {
    ok: true,
    stream: toUIMessageStream({
      stream: result.stream,
      onError: (error) => (input.dev ? errorMessage(error) : '模型调用失败'),
    }),
  };
}
