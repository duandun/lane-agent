import type { ComponentType } from 'react';
import {
  fileDiffView,
  searchView,
  terminalView,
  ViewDescriptorSchema,
  webSearchView,
  type LaneForm,
  type ViewDescriptor,
} from '@lane/lane-protocol';
import type { ToolStatus } from './blocks';

/** question 视图的交互上下文；由调用方提供，不进入持久化描述符。 */
export type QuestionViewContext = {
  form: LaneForm;
  count: number;
  pending: boolean;
  onReply: (answer: Record<string, unknown>) => void;
  onCancel: () => void;
};

/** approval 视图的交互上下文；同样不进入持久化描述符。 */
export type ApprovalViewContext = {
  id: string;
  sessionID: string;
  toolName: string;
  input: unknown;
  count: number;
  onReply: (decision: 'once' | 'reject') => void;
  onFullPermission: () => void;
};

export type ViewComponentProps = {
  descriptor: ViewDescriptor;
  status: ToolStatus;
  question?: QuestionViewContext;
  approval?: ApprovalViewContext;
};

/** props 校验器；与 zod schema 的 safeParse 形状一致，避免前端直接依赖 zod。 */
export type ViewPropsSchema = {
  safeParse(value: unknown): { success: boolean };
};

/** 一种视图的渲染定义：kind + 版本 + 放置位置 + props schema + 组件。 */
export type ViewDefinition = {
  kind: string;
  version: number;
  surface: 'card' | 'activity';
  propsSchema?: ViewPropsSchema;
  component: ComponentType<ViewComponentProps>;
};

export type ViewRegistry = {
  register(definition: ViewDefinition): () => void;
  get(kind: string, version: number): ViewDefinition | undefined;
};

function viewKey(kind: string, version: number): string {
  return `${kind}@${version}`;
}

/** 渲染端注册表；同一 kind 的不同版本可以并存，解析时精确匹配。 */
export function createViewRegistry(initial: ViewDefinition[] = []): ViewRegistry {
  const definitions = new Map<string, ViewDefinition>();
  for (const definition of initial) {
    definitions.set(viewKey(definition.kind, definition.version), definition);
  }
  return {
    register: (definition) => {
      const key = viewKey(definition.kind, definition.version);
      definitions.set(key, definition);
      return () => {
        if (definitions.get(key) === definition) definitions.delete(key);
      };
    },
    get: (kind, version) => definitions.get(viewKey(kind, version)),
  };
}

/** 按 kind 和 version 解析组件；未知 kind 或版本不兼容返回 undefined，由调用方回退。 */
export function resolveView(
  registry: ViewRegistry,
  descriptor: ViewDescriptor
): ViewDefinition | undefined {
  return registry.get(descriptor.kind, descriptor.version);
}

/** 读取落库在 tool part `toolMetadata.laneViews` 里的描述符；不合法就当作没有。 */
export function readPersistedViews(toolMetadata: unknown): ViewDescriptor[] | undefined {
  const raw = (toolMetadata as { laneViews?: unknown } | null | undefined)?.laneViews;
  if (raw === undefined) return undefined;
  const parsed = ViewDescriptorSchema.array().safeParse(raw);
  return parsed.success && parsed.data.length > 0 ? parsed.data : undefined;
}

/** 实时流里还没有持久化描述符时，用同一套纯 presenter 现场生成。 */
export function liveViews(name: string, input: unknown, output?: unknown): ViewDescriptor[] {
  const view =
    fileDiffView(name, input) ??
    terminalView(name, input, output) ??
    searchView(name, input, output) ??
    webSearchView(name, input, output);
  return view ? [view] : [];
}

/**
 * 优先用现场生成的描述符，这样执行中的输出（例如 bash 退出码）能立即反映；
 * 没有客户端 presenter 的工具再用消息里持久化的描述符。
 */
export function viewsForTool(block: {
  name: string;
  input?: unknown;
  output?: unknown;
  views?: ViewDescriptor[];
}): ViewDescriptor[] {
  const live = liveViews(block.name, block.input, block.output);
  return live.length ? live : (block.views ?? []);
}

/** 描述符的 props 是否符合视图定义；没有 schema 时放行。 */
export function viewPropsValid(definition: ViewDefinition, descriptor: ViewDescriptor): boolean {
  return !definition.propsSchema || definition.propsSchema.safeParse(descriptor.props).success;
}

/** 按注册表的 surface 把视图拆成卡片和活动组内容；未知 kind 默认卡片。 */
function splitViews(
  block: {
    name: string;
    input?: unknown;
    output?: unknown;
    views?: ViewDescriptor[];
  },
  registry: ViewRegistry
): { cards: ViewDescriptor[]; activity: ViewDescriptor[] } {
  const cards: ViewDescriptor[] = [];
  const activity: ViewDescriptor[] = [];
  for (const view of viewsForTool(block)) {
    (registry.get(view.kind, view.version)?.surface === 'activity' ? activity : cards).push(view);
  }
  return { cards, activity };
}

/** 需要单独成卡片展示的视图（未知 kind 也按卡片处理）。 */
export function cardViewsOf(
  block: {
    name: string;
    input?: unknown;
    output?: unknown;
    views?: ViewDescriptor[];
  },
  registry: ViewRegistry
): ViewDescriptor[] {
  return splitViews(block, registry).cards;
}

/** 放进活动组展开区展示的视图。 */
export function activityViewsOf(
  block: {
    name: string;
    input?: unknown;
    output?: unknown;
    views?: ViewDescriptor[];
  },
  registry: ViewRegistry
): ViewDescriptor[] {
  return splitViews(block, registry).activity;
}

/** 活动行折叠时的单行预览：终端显示命令，搜索显示模式，Web 显示查询。 */
export function viewPreview(descriptor: ViewDescriptor): string {
  const props = descriptor.props as Record<string, unknown>;
  if (descriptor.kind === 'terminal') return String(props.command ?? '');
  if (descriptor.kind === 'search') return String(props.pattern ?? '');
  if (descriptor.kind === 'web') return String(props.query ?? '');
  return '';
}
