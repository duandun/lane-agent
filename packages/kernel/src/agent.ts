import { randomUUID } from 'node:crypto';
import { stepCountIs, tool as sdkTool, ToolLoopAgent } from 'ai';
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

/** 跑一轮 agent loop，把 AI SDK 流映射成有序的 Lane 事件，同步交给 onEvent。 */
export async function runTurn(input: RunTurnInput): Promise<void> {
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

  const texts = new Map<string, string>();
  const reasonings = new Map<string, string>();
  const openTexts = new Set<string>();
  const openReasonings = new Set<string>();
  // 参数解析失败已记过 tool.failed，AI SDK 随后还会发同一个 tool-error，避免重复。
  const failedToolCalls = new Set<string>();
  let stepIndex = 0;
  let finish: { finishReason: string; totalUsage: unknown } | undefined;

  // mock 模型可能不发 text-start/text-end，按 delta 补开始、按 step 边界补结束。
  const endOpenParts = (): void => {
    for (const id of openTexts) {
      openTexts.delete(id);
      fire(EVENT.TextEnded, { id, text: texts.get(id) ?? '' });
    }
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
    });
    const result = await agent.stream({
      messages: input.messages,
      abortSignal: input.abortSignal,
    });

    for await (const part of result.stream) {
      switch (part.type) {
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
        case 'text-start':
          texts.set(part.id, '');
          openTexts.add(part.id);
          fire(EVENT.TextStarted, { id: part.id });
          break;
        case 'text-delta': {
          if (!openTexts.has(part.id)) {
            texts.set(part.id, '');
            openTexts.add(part.id);
            fire(EVENT.TextStarted, { id: part.id });
          }
          texts.set(part.id, (texts.get(part.id) ?? '') + part.text);
          fire(EVENT.TextDelta, { id: part.id, delta: part.text });
          break;
        }
        case 'text-end':
          openTexts.delete(part.id);
          fire(EVENT.TextEnded, { id: part.id, text: texts.get(part.id) ?? '' });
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

    endOpenParts();
    if (input.abortSignal?.aborted) {
      fire(EVENT.TurnInterrupted, {});
      return;
    }
    fire(
      EVENT.TurnSucceeded,
      finish ? { finishReason: finish.finishReason, usage: finish.totalUsage } : {}
    );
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
  }
}
