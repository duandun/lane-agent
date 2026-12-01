import { z } from 'zod';

/** 会话元信息。 */
export const SessionInfoSchema = z.object({
  id: z.string(),
  title: z.string(),
  createdAt: z.number(),
  updatedAt: z.number(),
  location: z.string(),
});
export type SessionInfo = z.infer<typeof SessionInfoSchema>;

/** 统一错误体，HTTP body 共用。 */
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
