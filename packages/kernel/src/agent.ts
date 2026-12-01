import { randomUUID } from 'node:crypto';
import {
  APICallError,
  convertToModelMessages,
  Output,
  RetryError,
  stepCountIs,
  StreamProviderError,
  tool as sdkTool,
  toUIMessageStream,
  ToolLoopAgent,
} from 'ai';
import type { InferUIMessageChunk, LanguageModel, TextStreamPart, ToolSet, UIMessage } from 'ai';
import { z } from 'zod';
import type { LaneErrorBody, LaneMessage } from '@lane/lane-protocol';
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
      execute: t.execute,
    });
  }
  return out;
}

/** write/bash 需用户审批，read/grep/glob 直接执行；requiresPermission 是映射来源。 */
function approvalConfig(tools: Record<string, KernelTool>): Record<string, 'user-approval'> {
  const approval: Record<string, 'user-approval'> = {};
  for (const [name, t] of Object.entries(tools)) {
    if (t.requiresPermission) approval[name] = 'user-approval';
  }
  return approval;
}

/** 结构化输出下 result.stream 的 text part 是 JSON 片段，过滤后改从 partialOutputStream.message 做后缀差分。 */
function mergeTextStream(result: {
  stream: AsyncIterable<TextStreamPart<ToolSet>> & ReadableStream<TextStreamPart<ToolSet>>;
  partialOutputStream: AsyncIterable<{ message?: unknown }>;
  output: PromiseLike<AgentOutputType | undefined>;
}): ReadableStream<TextStreamPart<ToolSet>> {
  const textId = randomUUID();
  let text = '';
  let started = false;
  const publish = (
    controller: ReadableStreamDefaultController<TextStreamPart<ToolSet>>,
    msg: string
  ): void => {
    if (!started && msg.length > 0) {
      started = true;
      controller.enqueue({ type: 'text-start', id: textId });
    }
    if (msg.length > text.length) {
      controller.enqueue({ type: 'text-delta', id: textId, text: msg.slice(text.length) });
      text = msg;
    }
  };

  return new ReadableStream<TextStreamPart<ToolSet>>({
    async start(controller) {
      const partialLoop = (async () => {
        try {
          for await (const partial of result.partialOutputStream) {
            publish(controller, typeof partial?.message === 'string' ? partial.message : '');
          }
          const out = await Promise.resolve(result.output).catch(() => undefined);
          if (out) publish(controller, out.message);
          if (started) controller.enqueue({ type: 'text-end', id: textId });
        } catch {
          // partialOutputStream 出错随 result.stream 的 error/finish 一起收尾
        }
      })();

      try {
        for await (const part of result.stream) {
          if (
            part.type === 'text-start' ||
            part.type === 'text-delta' ||
            part.type === 'text-end'
          ) {
            continue; // JSON 片段，不发
          }
          if (part.type === 'finish') await partialLoop; // text-end 必须先于 finish
          controller.enqueue(part);
        }
      } catch (err) {
        controller.error(err);
        return;
      }
      try {
        controller.close();
      } catch {
        // 已关闭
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
  model: LanguageModel;
  root: string;
  /** 完整 UIMessage 历史（含本轮 user 消息）。 */
  messages: LaneMessage[];
  abortSignal?: AbortSignal;
};

/** /v1/chat 的唯一运行入口：装配模型/工具/审批，跑 agent 并返回 UI stream 与折叠后的 assistant。 */
export async function runChat(input: RunChatInput): Promise<ChatRun> {
  const fileTools = makeFileTools(input.root);
  const tools = buildAgentTools(fileTools);
  const agent = new ToolLoopAgent({
    model: input.model,
    instructions: SYSTEM,
    tools,
    stopWhen: stepCountIs(8),
    output: Output.object({ schema: AgentOutput }),
    toolApproval: approvalConfig(fileTools),
  });
  const history = await convertToModelMessages(input.messages);
  const result = await agent.stream({ messages: history, abortSignal: input.abortSignal });

  let resolveMessages!: (m: LaneMessage[] | undefined) => void;
  const messagesPromise = new Promise<LaneMessage[] | undefined>((resolve) => {
    resolveMessages = resolve;
  });

  const stream = toUIMessageStream({
    stream: mergeTextStream(result),
    // originalMessages 让补发审批的续轮把工具调用补到既有 assistant 上，避免 tool-result 找不到归属。
    originalMessages: input.messages,
    generateMessageId: () => randomUUID(),
    onEnd: async ({ messages, responseMessage, outcome, isAborted, isCancelled }) => {
      const output = await Promise.resolve(result.output).catch(() => undefined);
      const metadata: Record<string, unknown> = {};
      if (output) metadata.output = output;
      if (outcome.status === 'failed') metadata.error = classifyFailure(outcome.error);
      if (Object.keys(metadata).length > 0) {
        responseMessage.metadata = {
          ...((responseMessage.metadata ?? {}) as Record<string, unknown>),
          ...metadata,
        };
      }
      resolveMessages(isAborted || isCancelled ? undefined : (messages as LaneMessage[]));
    },
  });

  return { stream, messages: messagesPromise };
}
