import { z } from 'zod';
import { EVENT } from './events';
import type { LaneEvent } from './types';

/** 会话元信息。 */
export const SessionInfoSchema = z.object({
  id: z.string(),
  title: z.string(),
  createdAt: z.number(),
  updatedAt: z.number(),
  location: z.string(),
});
export type SessionInfo = z.infer<typeof SessionInfoSchema>;

/** 需要用户审批的工具调用。 */
export const PermissionRequestSchema = z.object({
  id: z.string(),
  toolName: z.string(),
  input: z.unknown(),
});
export type PermissionRequest = z.infer<typeof PermissionRequestSchema>;

/** 统一错误体，HTTP body 与事件 payload 共用。 */
export const LaneErrorSchema = z.object({
  code: z.enum([
    'auth',
    'quota',
    'workspace',
    'upstream',
    'invalid-request',
    'not-found',
    'internal',
  ]),
  message: z.string(),
  retryable: z.boolean(),
});
export type LaneErrorBody = z.infer<typeof LaneErrorSchema>;

// 每种事件的 data 只描述路由/折叠必需的字段；工具输入输出保持 unknown，
// 完整校验属于 AI SDK 的类型层。
const TextStartedSchema = z.object({ id: z.string() });
const TextDeltaSchema = z.object({ id: z.string(), delta: z.string() });
const TextEndedSchema = z.object({ id: z.string(), text: z.string() });
const ReasoningStartedSchema = z.object({ id: z.string() });
const ReasoningDeltaSchema = z.object({ id: z.string(), delta: z.string() });
const ReasoningEndedSchema = z.object({ id: z.string(), text: z.string() });
const ToolStartedSchema = z.object({ id: z.string(), toolName: z.string() });
const ToolCalledSchema = z.object({ id: z.string(), toolName: z.string(), input: z.unknown() });
const ToolSucceededSchema = z.object({
  id: z.string(),
  toolName: z.string(),
  output: z.unknown(),
});
const ToolFailedSchema = z.object({
  id: z.string(),
  toolName: z.string(),
  error: z.string(),
  retryable: z.boolean().optional(),
});
const StepStartedSchema = z.object({ index: z.number() });
const StepEndedSchema = z.object({
  index: z.number(),
  usage: z.unknown(),
  finishReason: z.string(),
});

/** 信封固定，type 与 data 按 17 种事件做判别联合。 */
const event = <T extends string, D extends z.ZodType>(type: T, data: D) =>
  z.object({
    id: z.string(),
    seq: z.number(),
    created: z.number(),
    type: z.literal(type),
    data,
  });

export const LaneEventSchema = z.discriminatedUnion('type', [
  event(EVENT.TurnStarted, z.object({})),
  event(
    EVENT.TurnSucceeded,
    z.object({ finishReason: z.string().optional(), usage: z.unknown().optional() })
  ),
  event(EVENT.TurnFailed, LaneErrorSchema),
  event(EVENT.TurnInterrupted, z.object({})),
  event(EVENT.TextStarted, TextStartedSchema),
  event(EVENT.TextDelta, TextDeltaSchema),
  event(EVENT.TextEnded, TextEndedSchema),
  event(EVENT.ReasoningStarted, ReasoningStartedSchema),
  event(EVENT.ReasoningDelta, ReasoningDeltaSchema),
  event(EVENT.ReasoningEnded, ReasoningEndedSchema),
  event(EVENT.ToolStarted, ToolStartedSchema),
  event(EVENT.ToolCalled, ToolCalledSchema),
  event(EVENT.ToolSucceeded, ToolSucceededSchema),
  event(EVENT.ToolFailed, ToolFailedSchema),
  event(EVENT.StepStarted, StepStartedSchema),
  event(EVENT.StepEnded, StepEndedSchema),
  event(EVENT.PermissionAsked, PermissionRequestSchema),
]);

// 编译期检查：type 必须是 17 个字面量的联合；若退化成 string，Assert<false> 直接报错。
type Assert<T extends true> = T;
type _EventTypeIsLiteral = Assert<
  string extends z.infer<typeof LaneEventSchema>['type'] ? false : true
>;

/** 客户端/服务端收到事件后校验；非法事件直接抛错。 */
export function parseEvent(value: unknown): LaneEvent {
  return LaneEventSchema.parse(value);
}

/** 不抛错版本，调用方可自行决定丢弃还是上报。 */
export function safeParseEvent(value: unknown) {
  return LaneEventSchema.safeParse(value);
}

/**
 * 线上/持久化的消息形状对齐 AI SDK 的 UIMessage。
 * 只做结构校验，part 的细分由 AI SDK 在转 model message 时负责。
 */
export const uiMessageSchema = z.object({
  id: z.string(),
  role: z.enum(['system', 'user', 'assistant']),
  metadata: z.record(z.string(), z.unknown()).optional(),
  parts: z.array(z.record(z.string(), z.unknown())),
});
