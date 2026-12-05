import { z } from 'zod';

/** 视图上的可交互动作；本期只有静态展示，动作由渲染端按 id 解释。 */
export const ViewActionSchema = z.object({
  id: z.string().min(1),
  label: z.string().optional(),
});
export type ViewAction = z.infer<typeof ViewActionSchema>;

/** 视图放置位置：独立卡片或活动组内容。 */
export type ViewSurface = 'card' | 'activity';

/**
 * 随消息持久化的视图描述符：渲染端按 kind + version 找组件，props 是纯数据。
 * presenter 生成后不再做 I/O，历史重放直接使用。
 */
export const ViewDescriptorSchema = z.object({
  kind: z.string().min(1),
  version: z.number().int().positive(),
  props: z.record(z.string(), z.unknown()),
  actions: z.array(ViewActionSchema).optional(),
});
export type ViewDescriptor = z.infer<typeof ViewDescriptorSchema>;

/** 视图定义的唯一键；内核校验、插件注册和渲染端注册表共用。 */
export function viewKey(kind: string, version: number): string {
  return `${kind}@${version}`;
}
