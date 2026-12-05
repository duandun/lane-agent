import { z } from 'zod';
import { LaneFormFieldSchema, type LaneFormField } from './schemas';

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

/** 视图定义的唯一键；内核校验、插件注册和渲染端注册表共用。 */
export function viewKey(kind: string, version: number): string {
  return `${kind}@${version}`;
}

/** 文件 diff 视图的 props；diff 行由渲染端从两段文本计算。 */
export type FileDiffViewProps = { path: string; oldText: string; newText: string };

/** 终端视图的 props；运行中没有 output 时只有 command。 */
export type TerminalViewProps = {
  command: string;
  stdout?: string;
  stderr?: string;
  code?: number;
};

/** grep 的单条匹配；路径相对工作区，行号从 1 开始。 */
export type SearchMatch = { path: string; line: number; text: string };

/** 搜索视图：grep 按文件分组，glob 是路径列表；total 供头部展示。 */
export type SearchViewProps =
  | { mode: 'grep'; pattern: string; matches: SearchMatch[]; total: number }
  | { mode: 'glob'; pattern: string; files: string[]; total: number };

/** Web 视图：结构化来源列表；没有结构化结果时可带原始文本。 */
export type WebSearchSource = { title: string; url: string; snippet: string };
export type WebViewProps = { query: string; sources: WebSearchSource[]; text?: string };

/** 表单视图：字段形状与 LaneForm 一致，提交/取消由渲染端交互提供。 */
export type QuestionViewProps = { title: string; fields: LaneFormField[] };

/** 审批视图：工具名和模型给出的参数；允许/拒绝由渲染端交互提供。 */
export type ApprovalViewProps = { toolName: string; input: unknown };

export const FileDiffViewPropsSchema = z.object({
  path: z.string(),
  oldText: z.string(),
  newText: z.string(),
});

export const TerminalViewPropsSchema = z.object({
  command: z.string(),
  stdout: z.string().optional(),
  stderr: z.string().optional(),
  code: z.number().optional(),
});

export const SearchMatchSchema = z.object({
  path: z.string(),
  line: z.number().int().min(1),
  text: z.string(),
});

export const SearchViewPropsSchema = z.discriminatedUnion('mode', [
  z.object({
    mode: z.literal('grep'),
    pattern: z.string(),
    matches: z.array(SearchMatchSchema),
    total: z.number().int().nonnegative(),
  }),
  z.object({
    mode: z.literal('glob'),
    pattern: z.string(),
    files: z.array(z.string()),
    total: z.number().int().nonnegative(),
  }),
]);

export const WebSearchSourceSchema = z.object({
  title: z.string(),
  url: z.string(),
  snippet: z.string(),
});

export const WebViewPropsSchema = z.object({
  query: z.string(),
  sources: z.array(WebSearchSourceSchema),
  text: z.string().optional(),
});

export const QuestionViewPropsSchema = z.object({
  title: z.string(),
  fields: z.array(LaneFormFieldSchema),
});

export const ApprovalViewPropsSchema = z.object({
  toolName: z.string(),
  input: z.unknown(),
});
