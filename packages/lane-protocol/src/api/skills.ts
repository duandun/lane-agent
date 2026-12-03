import { z } from 'zod';
import { SkillInfoSchema } from '../schemas';

export const SaveSkillRequestSchema = z.object({
  name: z.string(),
  description: z.string(),
  body: z.string(),
  overwrite: z.boolean().optional(),
});
export type SaveSkillRequest = z.infer<typeof SaveSkillRequestSchema>;

export const SaveSkillResultSchema = z.discriminatedUnion('ok', [
  z.object({ ok: z.literal(true), path: z.string() }),
  z.object({
    ok: z.literal(false),
    reason: z.enum(['invalid', 'managed', 'exists', 'symlink']),
    message: z.string().optional(),
  }),
]);
export type SaveSkillResult = z.infer<typeof SaveSkillResultSchema>;

export const SkillListResponseSchema = z.object({
  data: z.array(SkillInfoSchema),
  root: z.string(),
  agentDesktopBin: z.string().nullable(),
});
export type SkillListResponse = z.infer<typeof SkillListResponseSchema>;
