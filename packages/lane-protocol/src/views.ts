import { z } from 'zod';

/** 视图上的可交互动作；本期只有静态展示，动作由渲染端按 id 解释。 */
export const ViewActionSchema = z.object({
  id: z.string().min(1),
  label: z.string().optional(),
});
export type ViewAction = z.infer<typeof ViewActionSchema>;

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

/** 文件 diff 视图的 props；diff 行由渲染端从两段文本计算。 */
export type FileDiffViewProps = { path: string; oldText: string; newText: string };

/**
 * write/edit 的纯 presenter：只从工具输入提取路径和前后文本，不读文件、不访问会话。
 * 没有任何改动（例如写空文件）时返回 null，与现有卡片的行为一致。
 */
export function fileDiffView(name: string, input: unknown): ViewDescriptor | null {
  if (!input || typeof input !== 'object') return null;
  const value = input as Record<string, unknown>;
  const path = typeof value.path === 'string' ? value.path : '';
  if (!path) return null;

  if (name === 'write') {
    const content = typeof value.content === 'string' ? value.content : '';
    if (!content) return null;
    return { kind: 'file-diff', version: 1, props: { path, oldText: '', newText: content } };
  }

  if (name === 'edit') {
    const oldText = typeof value.oldString === 'string' ? value.oldString : '';
    const newText = typeof value.newString === 'string' ? value.newString : '';
    if (!oldText || oldText === newText) return null;
    return { kind: 'file-diff', version: 1, props: { path, oldText, newText } };
  }

  return null;
}
