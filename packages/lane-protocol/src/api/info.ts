import { z } from 'zod';

export const InfoResponseSchema = z.object({
  cwd: z.string(),
  platform: z.string(),
  arch: z.string(),
});
export type InfoResponse = z.infer<typeof InfoResponseSchema>;
