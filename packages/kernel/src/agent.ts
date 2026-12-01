import { randomUUID } from 'node:crypto';
import { stepCountIs, streamText, tool as sdkTool, wrapLanguageModel } from 'ai';
import type { LanguageModel, ModelMessage, ToolSet } from 'ai';
import { EVENT } from '@lane/lane-protocol';
import type { LaneEvent, PermissionRequest } from '@lane/lane-protocol';
import type { KernelTool } from './tools';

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

// 兼容不按 v4 规范产出 finish 的模型（如测试 mock）：补齐 finish，字符串 finishReason 转对象。
// 否则 AI SDK 会把流当作 interrupted，工具永远不会执行。
function compatibleModel(model: LanguageModel): LanguageModel {
  return wrapLanguageModel({
    model: model as Exclude<LanguageModel, string>,
    middleware: {
      wrapStream: async ({ doStream }) => {
        const { stream, ...rest } = await doStream();
        let sawFinish = false;
        let sawToolCall = false;
        const openTexts = new Set<string>();
        const openReasonings = new Set<string>();
        const closeParts = (controller: TransformStreamDefaultController<any>) => {
          for (const id of openTexts) controller.enqueue({ type: 'text-end', id });
          for (const id of openReasonings) controller.enqueue({ type: 'reasoning-end', id });
          openTexts.clear();
          openReasonings.clear();
        };
        return {
          ...rest,
          stream: stream.pipeThrough(
            new TransformStream({
              transform(part, controller) {
                if (part.type === 'tool-call') sawToolCall = true;
                // mock 模型可能只发 delta，AI SDK 内部要求 start 先到。
                if (part.type === 'text-start') openTexts.add(part.id);
                if (part.type === 'text-delta' && !openTexts.has(part.id)) {
                  openTexts.add(part.id);
                  controller.enqueue({ type: 'text-start', id: part.id });
                }
                if (part.type === 'text-end') openTexts.delete(part.id);
                if (part.type === 'reasoning-start') openReasonings.add(part.id);
                if (part.type === 'reasoning-delta' && !openReasonings.has(part.id)) {
                  openReasonings.add(part.id);
                  controller.enqueue({ type: 'reasoning-start', id: part.id });
                }
                if (part.type === 'reasoning-end') openReasonings.delete(part.id);
                if (part.type === 'finish') {
                  sawFinish = true;
                  closeParts(controller);
                  const reason: any = part.finishReason;
                  controller.enqueue({
                    ...part,
                    finishReason:
                      typeof reason === 'string' ? { unified: reason, raw: reason } : reason,
                  } as any);
                  return;
                }
                controller.enqueue(part);
              },
              flush(controller) {
                if (sawFinish) return;
                closeParts(controller);
                controller.enqueue({
                  type: 'finish',
                  finishReason: {
                    unified: sawToolCall ? 'tool-calls' : 'interrupted',
                    raw: undefined,
                  },
                  usage: {
                    inputTokens: {
                      total: 0,
                      noCache: undefined,
                      cacheRead: undefined,
                      cacheWrite: undefined,
                    },
                    outputTokens: { total: 0, text: undefined, reasoning: undefined },
                  },
                });
              },
            })
          ),
        };
      },
    },
  });
}

export type RunTurnInput = {
  model: LanguageModel;
  system: string;
  messages: unknown[];
  tools: Record<string, KernelTool>;
  abortSignal?: AbortSignal;
  baseSeq: number;
  onPermission(req: PermissionRequest): Promise<'allow' | 'deny'>;
};

/** 跑一轮 agent loop，把 AI SDK 流映射成有序的 Lane 事件。 */
export async function* runTurn(input: RunTurnInput): AsyncIterable<LaneEvent> {
  let seq = input.baseSeq;
  const emit = <T>(type: string, data: T): LaneEvent<T> => ({
    id: randomUUID(),
    seq: seq++,
    created: Date.now(),
    type,
    data,
  });

  // 审批闭包挂到每个需审批的工具上，工具执行前先问一次。
  const tools: ToolSet = {};
  for (const [name, t] of Object.entries(input.tools)) {
    tools[name] = sdkTool({
      description: t.description,
      inputSchema: t.schema,
      execute: async (value: unknown) => {
        if (t.requiresPermission) {
          const decision = await input.onPermission({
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

  yield emit(EVENT.TurnStarted, {});

  const texts = new Map<string, string>();
  const reasonings = new Map<string, string>();
  const openTexts = new Set<string>();
  const openReasonings = new Set<string>();
  let stepIndex = 0;
  let finish: { finishReason: string; totalUsage: unknown } | undefined;

  // mock 模型可能不发 text-start/text-end，按 delta 补开始、按 step 边界补结束。
  const endOpenParts = (): LaneEvent[] => {
    const out: LaneEvent[] = [];
    for (const id of openTexts) {
      openTexts.delete(id);
      out.push(emit(EVENT.TextEnded, { id, text: texts.get(id) ?? '' }));
    }
    for (const id of openReasonings) {
      openReasonings.delete(id);
      out.push(emit(EVENT.ReasoningEnded, { id, text: reasonings.get(id) ?? '' }));
    }
    return out;
  };

  try {
    const result = streamText({
      model: compatibleModel(input.model),
      system: input.system,
      messages: input.messages as ModelMessage[],
      tools,
      stopWhen: stepCountIs(8),
      abortSignal: input.abortSignal,
    });

    for await (const part of result.fullStream) {
      switch (part.type) {
        case 'start-step':
          yield emit(EVENT.StepStarted, { index: stepIndex });
          break;
        case 'finish-step':
          for (const event of endOpenParts()) yield event;
          yield emit(EVENT.StepEnded, {
            index: stepIndex,
            usage: part.usage,
            finishReason: part.finishReason,
          });
          stepIndex += 1;
          break;
        case 'text-start':
          texts.set(part.id, '');
          openTexts.add(part.id);
          yield emit(EVENT.TextStarted, { id: part.id });
          break;
        case 'text-delta': {
          if (!openTexts.has(part.id)) {
            texts.set(part.id, '');
            openTexts.add(part.id);
            yield emit(EVENT.TextStarted, { id: part.id });
          }
          texts.set(part.id, (texts.get(part.id) ?? '') + part.text);
          yield emit(EVENT.TextDelta, { id: part.id, delta: part.text });
          break;
        }
        case 'text-end':
          openTexts.delete(part.id);
          yield emit(EVENT.TextEnded, { id: part.id, text: texts.get(part.id) ?? '' });
          break;
        case 'reasoning-start':
          reasonings.set(part.id, '');
          openReasonings.add(part.id);
          yield emit(EVENT.ReasoningStarted, { id: part.id });
          break;
        case 'reasoning-delta': {
          if (!openReasonings.has(part.id)) {
            reasonings.set(part.id, '');
            openReasonings.add(part.id);
            yield emit(EVENT.ReasoningStarted, { id: part.id });
          }
          reasonings.set(part.id, (reasonings.get(part.id) ?? '') + part.text);
          yield emit(EVENT.ReasoningDelta, { id: part.id, delta: part.text });
          break;
        }
        case 'reasoning-end':
          openReasonings.delete(part.id);
          yield emit(EVENT.ReasoningEnded, { id: part.id, text: reasonings.get(part.id) ?? '' });
          break;
        case 'tool-call': {
          let toolInput: unknown = part.input;
          if (typeof toolInput === 'string') {
            try {
              toolInput = JSON.parse(toolInput);
            } catch {
              yield emit(EVENT.ToolFailed, {
                id: part.toolCallId,
                toolName: part.toolName,
                error: '工具参数不是合法 JSON',
                retryable: false,
              });
              break;
            }
          }
          yield emit(EVENT.ToolStarted, { id: part.toolCallId, toolName: part.toolName });
          yield emit(EVENT.ToolCalled, {
            id: part.toolCallId,
            toolName: part.toolName,
            input: toolInput,
          });
          break;
        }
        case 'tool-result':
          yield emit(EVENT.ToolSucceeded, {
            id: part.toolCallId,
            toolName: part.toolName,
            output: part.output,
          });
          break;
        case 'tool-error':
          yield emit(EVENT.ToolFailed, {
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

    for (const event of endOpenParts()) yield event;
    if (input.abortSignal?.aborted) {
      yield emit(EVENT.TurnInterrupted, {});
      return;
    }
    yield emit(
      EVENT.TurnSucceeded,
      finish ? { finishReason: finish.finishReason, usage: finish.totalUsage } : {}
    );
  } catch (err) {
    if (input.abortSignal?.aborted || isAbortError(err)) {
      yield emit(EVENT.TurnInterrupted, {});
    } else {
      yield emit(EVENT.TurnFailed, {
        code: 'upstream',
        message: errorMessage(err),
        retryable: false,
      });
    }
  }
}
