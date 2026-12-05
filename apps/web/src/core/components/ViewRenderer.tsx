import { Component, type ComponentType, type ReactNode } from 'react';
import { viewDefinition, type BuiltinViewKind } from '@lane/lane-views';
import type { ViewDescriptor } from '@lane/lane-protocol';
import ApprovalView from './ApprovalView';
import FileChange from './FileChange';
import QuestionView from './QuestionView';
import SearchView from './SearchView';
import TerminalView from './TerminalView';
import WebView from './WebView';
import type { ToolStatus } from '../lib/blocks';
import { fileDiffFromViewProps } from '../lib/diff';
import {
  createViewRegistry,
  resolveView,
  viewPropsValid,
  type ApprovalViewContext,
  type QuestionViewContext,
  type ViewComponentProps,
} from '../lib/views';

/** 文件 diff 视图：props 只有两段文本，行级差异在这里算，组件保持纯展示。 */
function FileDiffView({ descriptor, status }: { descriptor: ViewDescriptor; status: ToolStatus }) {
  const diff = fileDiffFromViewProps(descriptor.props);
  return diff ? <FileChange diff={diff} status={status} /> : null;
}

/** 未知 kind、版本不兼容或内容解析失败时的通用卡片。 */
function ViewFallback({ descriptor }: { descriptor: ViewDescriptor }) {
  return (
    <div className="min-w-0 overflow-hidden rounded-xl border border-(--line) bg-(--panel)">
      <div className="border-b border-(--line) px-3.5 py-2.5 font-mono text-xs text-(--muted)">
        {descriptor.kind} v{descriptor.version}
      </div>
      <pre className="max-h-[360px] overflow-auto px-3 py-2 font-mono text-xs leading-[1.6] whitespace-pre-wrap">
        {JSON.stringify(descriptor.props, null, 2)}
      </pre>
    </div>
  );
}

/** 单个视图渲染失败时只降级自己，不影响同一活动组的其他视图。 */
class ViewErrorBoundary extends Component<
  { fallback: ReactNode; children: ReactNode },
  { failed: boolean }
> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error: unknown) {
    console.error('[view] 渲染失败', error);
  }

  render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

/** 渲染端内置视图；元数据来自 lane-protocol 的 VIEW_KINDS，组件只在渲染端注册。 */
const builtinComponents: Record<BuiltinViewKind, ComponentType<ViewComponentProps>> = {
  'file-diff': FileDiffView,
  terminal: TerminalView,
  search: SearchView,
  web: WebView,
  question: QuestionView,
  approval: ApprovalView,
};

export const viewRegistry = createViewRegistry(
  (Object.keys(builtinComponents) as BuiltinViewKind[]).map((kind) => ({
    ...viewDefinition(kind),
    component: builtinComponents[kind],
  }))
);

export default function ViewRenderer({
  descriptor,
  status,
  question,
  approval,
}: {
  descriptor: ViewDescriptor;
  status: ToolStatus;
  question?: QuestionViewContext;
  approval?: ApprovalViewContext;
}) {
  const definition = resolveView(viewRegistry, descriptor);
  if (!definition || !viewPropsValid(definition, descriptor)) {
    return <ViewFallback descriptor={descriptor} />;
  }
  const Component = definition.component;
  return (
    <ViewErrorBoundary
      key={`${descriptor.kind}@${descriptor.version}`}
      fallback={<ViewFallback descriptor={descriptor} />}
    >
      <Component descriptor={descriptor} status={status} question={question} approval={approval} />
    </ViewErrorBoundary>
  );
}
