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

/** 模型引用：供应商配置键 + 目录键。 */
export const ModelRefSchema = z.object({
  providerID: z.string(),
  id: z.string(),
});
export type ModelRef = z.infer<typeof ModelRefSchema>;

/** 模型目录条目。 */
export const LaneModelInfoSchema = z.object({
  id: z.string(),
  name: z.string(),
  provider: z.string(),
  capabilities: z.object({ input: z.array(z.enum(['text', 'image'])) }),
  limit: z.object({ context: z.number(), output: z.number() }),
  cost: z.object({ input: z.number(), output: z.number() }),
  reasoningEffort: z.enum(['low', 'medium', 'high']).optional(),
});
export type LaneModelInfo = z.infer<typeof LaneModelInfoSchema>;

export const AgentInfoSchema = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string().optional(),
  model: ModelRefSchema.optional(),
});
export type AgentInfo = z.infer<typeof AgentInfoSchema>;

export const SkillInfoSchema = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string(),
});
export type SkillInfo = z.infer<typeof SkillInfoSchema>;

export const LaneStepSchema = z.object({
  index: z.number().int().nonnegative(),
  started: z.number(),
  ended: z.number().optional(),
  firstToken: z.number().optional(),
  finish: z.string().optional(),
  tokens: z.object({ input: z.number(), output: z.number(), total: z.number() }),
  cost: z.number(),
  error: z.boolean().optional(),
});
export type LaneStep = z.infer<typeof LaneStepSchema>;

export const LaneFormValueSchema = z.union([
  z.string(),
  z.number(),
  z.boolean(),
  z.array(z.string()),
]);
export type LaneFormValue = z.infer<typeof LaneFormValueSchema>;

export const LaneFormFieldSchema = z.object({
  key: z.string(),
  title: z.string().optional(),
  description: z.string().optional(),
  required: z.boolean().optional(),
  hidden: z.boolean().optional(),
  when: z
    .array(
      z.object({
        key: z.string(),
        op: z.enum(['eq', 'neq']),
        value: z.union([z.string(), z.number(), z.boolean()]),
      })
    )
    .optional(),
  type: z.enum(['string', 'multiselect']),
  options: z
    .array(z.object({ value: z.string(), label: z.string(), description: z.string().optional() }))
    .optional(),
  custom: z.boolean().optional(),
  default: z.union([z.string(), z.array(z.string())]).optional(),
});
export type LaneFormField = z.infer<typeof LaneFormFieldSchema>;

export const LaneFormSchema = z.object({
  id: z.string(),
  sessionID: z.string(),
  title: z.string(),
  fields: z.array(LaneFormFieldSchema),
});
export type LaneForm = z.infer<typeof LaneFormSchema>;

export const LaneFormAnswerSchema = z.object({
  formID: z.string(),
  answer: z.record(z.string(), LaneFormValueSchema).optional(),
  cancel: z.boolean().optional(),
});
export type LaneFormAnswer = z.infer<typeof LaneFormAnswerSchema>;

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
