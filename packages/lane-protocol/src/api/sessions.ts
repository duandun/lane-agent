import { z } from 'zod';

/** 运行中追问：注入当前 run 的下一个 step；id 用于客户端和 UI part 对齐。 */
export const SteerRequestSchema = z.object({
  id: z.string().min(1).max(128).optional(),
  text: z.string().trim().min(1),
});
export type SteerRequest = z.infer<typeof SteerRequestSchema>;
