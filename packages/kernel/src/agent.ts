import { randomUUID } from 'node:crypto';
import { Output, stepCountIs, tool as sdkTool, ToolLoopAgent } from 'ai';
import type { LanguageModel, ModelMessage, ToolSet } from 'ai';
import { z } from 'zod';
import { EVENT } from '@lane/lane-protocol';
import type { LaneEvent, PermissionRequest } from '@lane/lane-protocol';
import type { KernelTool } from './tools';

/** 最终回复的结构化对象：正文 + 改动文件 + 后续步骤。 */
export const AgentOutput = z.object({
  message: z.string(),
  filesChanged: z.array(z.string()),
  nextSteps: z.array(z.string()).optional(),
});
export type AgentOutputType = z.infer<typeof AgentOutput>;

/**
 * 结构化输出下 result.stream 的 text part 是 JSON 片段，不能发给 UI。
 * 文本从 partialOutputStream 的 message 做后缀差分发出 text.* 事件，结束后用权威 output 对齐，
 * 返回结构化对象（中断/解析失败时为 undefined）。
 */
async function emitTextFromOutput(
  partialOutputStream: AsyncIterable<{ message?: unknown }>,
  output: PromiseLike<AgentOutputType>,
  fire: (type: string, data: unknown) => void
): Promise<AgentOutputType | undefined> {
  const textId = randomUUID();
  let text = '';
  let started = false;
  // 提前挂 catch：流错误时 for-await 会先抛，避免 output 拒绝成为未处理 rejection。
  const outPromise = Promise.resolve(output).catch(() => undefined);
  const publish = (msg: string): void => {
    if (!started && msg.length > 0) {
      started = true;
      fire(EVENT.TextStarted, { id: textId });
    }
    if (msg.length > text.length) {
      fire(EVENT.TextDelta, { id: textId, delta: msg.slice(text.length) });
      text = msg;
    }
  };
  for await (const partial of partialOutputStream) {
    publish(typeof partial?.message === 'string' ? partial.message : '');
  }
  const out = await outPromise;
  if (out) publish(out.message);
  if (started) fire(EVENT.TextEnded, { id: textId, text });
  return out;
}

/** 权限拒绝作为工具错误抛给 AI SDK，由 tool-error part 映射为 tool.failed。 */
class DeniedError extends Error {
  constructor(toolName: string) {
    super(`权限拒绝：${toolName}`);
    this.name = 'DeniedError';
  }
}

const errorMessage = (err: unknown): string => {
  if (err instanceof Error) return err.message;
  return String(err);
};

const isAbortError = (err: unknown): boolean => {
  const name = (err as { name?: string } | null)?.name;
  return name === 'AbortError' || name === 'ResponseAborted';
};

/** 把内核工具包成 AI SDK 工具；审批闭包挂到需审批的工具上，runTurn 与 /v1/chat 共用。 */
export function buildAgentTools(
  tools: Record<string, KernelTool>,
  onPermission: (req: PermissionRequest) => Promise<'allow' | 'deny'>
): ToolSet {
  const out: ToolSet = {};
  for (const [name, t] of Object.entries(tools)) {
    out[name] = sdkTool({
      description: t.description,
      inputSchema: t.schema,
      execute: async (value: unknown) => {
        if (t.requiresPermission) {
          const decision = await onPermission({
            id: randomUUID(),
            toolName: name,
            input: value,
          });
          if (decision === 'deny') throw new DeniedError(name);
        }
        return t.execute(value);
      },
    });
  }
  return out;
}

export type RunTurnInput = {
  model: LanguageModel;
  system: string;
  messages: ModelMessage[];
  tools: Record<string, KernelTool>;
  abortSignal?: AbortSignal;
  baseSeq: number;
  /** 最大步数，默认 8；传给 ToolLoopAgent 的 stopWhen。 */
  maxSteps?: number;
  onPermission(req: PermissionRequest): Promise<'allow' | 'deny'>;
  /** 每个 Lane 事件生成后同步回调；调用方负责广播/落库。 */
  onEvent(event: LaneEvent): void;
};

/** 跑一轮 agent loop，把 AI SDK 流映射成有序的 Lane 事件，同步交给 onEvent；返回结构化最终回复。 */
export async function runTurn(input: RunTurnInput): Promise<AgentOutputType | undefined> {
  let seq = input.baseSeq;
  const emit = <T>(type: string, data: T): LaneEvent<T> => ({
    id: randomUUID(),
    seq: seq++,
    created: Date.now(),
    type,
    data,
  });
  const fire = <T>(type: string, data: T): void => {
    input.onEvent(emit(type, data));
  };

  const tools = buildAgentTools(input.tools, input.onPermission);

  fire(EVENT.TurnStarted, {});

  const reasonings = new Map<string, string>();
  const openReasonings = new Set<string>();
  // 参数解析失败已记过 tool.failed，AI SDK 随后还会发同一个 tool-error，避免重复。
  const failedToolCalls = new Set<string>();
  let stepIndex = 0;
  let finish: { finishReason: string; totalUsage: unknown } | undefined;

  // mock 模型可能不发 reasoning-start/end，按 step 边界补结束。
  const endOpenParts = (): void => {
    for (const id of openReasonings) {
      openReasonings.delete(id);
      fire(EVENT.ReasoningEnded, { id, text: reasonings.get(id) ?? '' });
    }
  };

  try {
    const agent = new ToolLoopAgent({
      model: input.model,
      instructions: input.system,
      tools,
      stopWhen: stepCountIs(input.maxSteps ?? 8),
      output: Output.object({ schema: AgentOutput }),
    });
    const result = await agent.stream({
      messages: input.messages,
      abortSignal: input.abortSignal,
    });

    // 文本从 partialOutputStream 发出（result.stream 的 text part 是 JSON 片段，忽略）。
    const textDone = emitTextFromOutput(result.partialOutputStream, result.output, fire);

    const streamLoop = (async (): Promise<void> => {
      for await (const part of result.stream) {
        switch (part.type) {
          case 'text-start':
          case 'text-delta':
          case 'text-end':
            break;
          case 'start-step':
            fire(EVENT.StepStarted, { index: stepIndex });
            break;
          case 'finish-step':
            endOpenParts();
            fire(EVENT.StepEnded, {
              index: stepIndex,
              usage: part.usage,
              finishReason: part.finishReason,
            });
            stepIndex += 1;
            break;
          case 'reasoning-start':
            reasonings.set(part.id, '');
            openReasonings.add(part.id);
            fire(EVENT.ReasoningStarted, { id: part.id });
            break;
          case 'reasoning-delta': {
            if (!openReasonings.has(part.id)) {
              reasonings.set(part.id, '');
              openReasonings.add(part.id);
              fire(EVENT.ReasoningStarted, { id: part.id });
            }
            reasonings.set(part.id, (reasonings.get(part.id) ?? '') + part.text);
            fire(EVENT.ReasoningDelta, { id: part.id, delta: part.text });
            break;
          }
          case 'reasoning-end':
            openReasonings.delete(part.id);
            fire(EVENT.ReasoningEnded, { id: part.id, text: reasonings.get(part.id) ?? '' });
            break;
          case 'tool-call': {
            let toolInput: unknown = part.input;
            if (typeof toolInput === 'string') {
              try {
                toolInput = JSON.parse(toolInput);
              } catch {
                failedToolCalls.add(part.toolCallId);
                fire(EVENT.ToolFailed, {
                  id: part.toolCallId,
                  toolName: part.toolName,
                  error: '工具参数不是合法 JSON',
                  retryable: false,
                });
                break;
              }
            }
            fire(EVENT.ToolStarted, { id: part.toolCallId, toolName: part.toolName });
            fire(EVENT.ToolCalled, {
              id: part.toolCallId,
              toolName: part.toolName,
              input: toolInput,
            });
            break;
          }
          case 'tool-result':
            fire(EVENT.ToolSucceeded, {
              id: part.toolCallId,
              toolName: part.toolName,
              output: part.output,
            });
            break;
          case 'tool-error':
            if (failedToolCalls.has(part.toolCallId)) break;
            fire(EVENT.ToolFailed, {
              id: part.toolCallId,
              toolName: part.toolName,
              error: errorMessage(part.error),
              retryable: false,
            });
            break;
          case 'finish':
            finish = part;
            break;
          case 'abort':
            throw new DOMException('已中断', 'AbortError');
          case 'error':
            throw part.error;
          default:
            break;
        }
      }
    })();

    const [, output] = await Promise.all([streamLoop, textDone]);

    endOpenParts();
    if (input.abortSignal?.aborted) {
      fire(EVENT.TurnInterrupted, {});
      return undefined;
    }
    fire(
      EVENT.TurnSucceeded,
      finish ? { finishReason: finish.finishReason, usage: finish.totalUsage } : {}
    );
    return output;
  } catch (err) {
    if (input.abortSignal?.aborted || isAbortError(err)) {
      fire(EVENT.TurnInterrupted, {});
    } else {
      fire(EVENT.TurnFailed, {
        code: 'upstream',
        message: errorMessage(err),
        retryable: false,
      });
    }
    return undefined;
  }
}
