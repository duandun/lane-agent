import { z } from 'zod';
import { AgentInfoSchema } from '../schemas';

export const JsonObjectSchema = z.record(z.string(), z.unknown());
export type JsonObject = z.infer<typeof JsonObjectSchema>;

export const ConfigResponseSchema = z.object({ config: JsonObjectSchema });
export type ConfigResponse = z.infer<typeof ConfigResponseSchema>;

/** 自定义模型写入；provider/model 都是部分字段，未提供的保留原值。 */
export const ModelWriteSchema = z.object({
  previousModelID: z.string().optional(),
  provider: z
    .object({
      name: z.string().optional(),
      package: z.string().optional(),
      env: z.array(z.string()).optional(),
      settings: z
        .object({
          baseURL: z.string().optional(),
          apiKey: z.string().optional(),
        })
        .optional(),
    })
    .optional(),
  model: z
    .object({
      name: z.string().optional(),
      settings: z.record(z.string(), z.unknown()).optional(),
      capabilities: z.object({ input: z.array(z.enum(['text', 'image'])) }).optional(),
      limit: z.object({ context: z.number().optional(), output: z.number().optional() }).optional(),
      cost: z.object({ input: z.number().optional(), output: z.number().optional() }).optional(),
      reasoningEffort: z.enum(['low', 'medium', 'high']).nullable().optional(),
    })
    .optional(),
});
export type ModelWrite = z.infer<typeof ModelWriteSchema>;

export const ModelPatchSchema = ModelWriteSchema.omit({ previousModelID: true });
export type ModelPatch = z.infer<typeof ModelPatchSchema>;

/** 项目角色写入；null 表示删除该字段。 */
export const AgentWriteSchema = z.object({
  previousID: z.string().optional(),
  description: z.string().nullable().optional(),
  system: z.string().nullable().optional(),
  model: z.string().nullable().optional(),
});
export type AgentWrite = z.infer<typeof AgentWriteSchema>;

export const AgentTemplateSchema = AgentInfoSchema.extend({
  system: z.string(),
  description: z.string(),
});
export type AgentTemplate = z.infer<typeof AgentTemplateSchema>;

export const AgentTemplatesResponseSchema = z.object({ data: z.array(AgentTemplateSchema) });
export type AgentTemplatesResponse = z.infer<typeof AgentTemplatesResponseSchema>;

export const SeedAgentsResponseSchema = z.object({
  seeded: z.number().int().nonnegative(),
});
export type SeedAgentsResponse = z.infer<typeof SeedAgentsResponseSchema>;

export const IdentityResponseSchema = z.object({ path: z.string() });
export type IdentityResponse = z.infer<typeof IdentityResponseSchema>;
