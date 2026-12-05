import type * as React from 'react';
import type * as antd from 'antd';
import type * as zod from 'zod';
import type { ViewSurface } from '@lane/lane-protocol';

/** 视图状态：运行中 / 成功 / 失败。 */
export type ViewStatus = 'running' | 'ok' | 'error';

export type ViewPluginRenderContext = { status: ViewStatus };

/** 插件注册的数据驱动视图：只读 props，render 不许做 I/O。 */
export type ViewPluginDefinition = {
  kind: string;
  version: number;
  surface: ViewSurface;
  propsSchema: zod.ZodType;
  render(props: Record<string, unknown>, context: ViewPluginRenderContext): React.ReactNode;
};

/** 宿主注入的 antd 组件，和宿主共享同一个实例和主题。 */
export type LaneUiKit = {
  Alert: typeof antd.Alert;
  Button: typeof antd.Button;
  Card: typeof antd.Card;
  Empty: typeof antd.Empty;
  Input: typeof antd.Input;
  InputNumber: typeof antd.InputNumber;
  Space: typeof antd.Space;
  Spin: typeof antd.Spin;
  Tag: typeof antd.Tag;
  Typography: typeof antd.Typography;
};

export type ViewPluginApi = {
  React: typeof React;
  ui: LaneUiKit;
  zod: typeof zod.z;
  register(definition: ViewPluginDefinition): () => void;
};

/** 渲染端视图插件；identity 与 API 版本由内核插件 manifest 负责。 */
export type ViewPlugin = {
  setup(api: ViewPluginApi): void;
  dispose?(): void;
};

// 经典 JSX 模式下的全局命名空间；React 19 只提供 React.JSX。
declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace JSX {
    type Element = React.ReactNode;
    type IntrinsicElements = React.JSX.IntrinsicElements;
    interface ElementChildrenAttribute {
      children: unknown;
    }
  }
}
