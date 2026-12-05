import { z } from 'zod';
import { SkillInfoSchema } from '@lane/lane-protocol';

/** 权限模式：只读 / 工作区内修改 / 完全权限。 */
export const PermissionModeSchema = z.enum(['read-only', 'workspace', 'full']);
export type PermissionMode = z.infer<typeof PermissionModeSchema>;

/** 策略能看到的工具信息；只够做审批判断，不暴露参数。 */
export const ApprovalToolSchema = z.object({
  name: z.string(),
  requiresPermission: z.boolean(),
});
export type ApprovalTool = z.infer<typeof ApprovalToolSchema>;

/** 工具审批策略；返回 true 表示该工具本次需要用户审批。 */
export const ApprovalPolicySchema = z.object({
  id: z.string().min(1),
  requiresApproval: z.function({
    input: [ApprovalToolSchema, z.object({ permissionMode: PermissionModeSchema })],
    output: z.boolean(),
  }),
});
export type ApprovalPolicy = z.infer<typeof ApprovalPolicySchema>;

/** 技能列表项：技能元信息 + SKILL.md 路径。 */
export const SkillEntrySchema = z.object({
  info: SkillInfoSchema,
  path: z.string(),
});
export type SkillEntry = z.infer<typeof SkillEntrySchema>;

/** 已解析的技能正文。 */
export const ResolvedSkillSchema = z.object({
  id: z.string(),
  name: z.string(),
  text: z.string(),
});
export type ResolvedSkill = z.infer<typeof ResolvedSkillSchema>;

/** 保存技能的输入；overwrite 为 true 时允许覆盖已存在文件。 */
export const SaveSkillInputSchema = z.object({
  name: z.string(),
  description: z.string(),
  body: z.string(),
  overwrite: z.boolean().optional(),
});
export type SaveSkillInput = z.infer<typeof SaveSkillInputSchema>;

export const SaveSkillResultSchema = z.discriminatedUnion('ok', [
  z.object({ ok: z.literal(true), path: z.string() }),
  z.object({
    ok: z.literal(false),
    reason: z.enum(['invalid', 'managed', 'exists', 'symlink']),
    message: z.string().optional(),
  }),
]);
export type SaveSkillResult = z.infer<typeof SaveSkillResultSchema>;

/** 技能来源：列表、保存和按 id 读取正文。 */
export const SkillSourceSchema = z.object({
  id: z.string().min(1),
  list: z.function({
    input: [z.string().optional()],
    output: z.union([z.promise(z.array(SkillEntrySchema)), z.array(SkillEntrySchema)]),
  }),
  save: z.function({
    input: [z.string(), SaveSkillInputSchema],
    output: z.promise(SaveSkillResultSchema),
  }),
  resolve: z.function({
    input: [z.array(z.string()), z.string().optional()],
    output: z.promise(z.array(ResolvedSkillSchema)),
  }),
});
export type SkillSource = z.infer<typeof SkillSourceSchema>;
