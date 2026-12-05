/**
 * 与宿主 `apps/web/src/core/lib/viewPlugins.ts` 的公开契约保持一致。
 * 视图插件 API 发布为独立包后，把这里换成从该包 import。
 */
export type ViewStatus = 'running' | 'ok' | 'error';

export type ViewPluginDefinition = {
  kind: string;
  version: number;
  surface: 'card' | 'activity';
  propsSchema: import('zod').ZodType;
  render(
    props: Record<string, unknown>,
    context: { status: ViewStatus }
  ): import('react').ReactNode;
};

export type ViewPluginApi = {
  React: typeof import('react');
  ui: {
    Alert: typeof import('antd').Alert;
    Button: typeof import('antd').Button;
    Card: typeof import('antd').Card;
    Empty: typeof import('antd').Empty;
    Input: typeof import('antd').Input;
    InputNumber: typeof import('antd').InputNumber;
    Space: typeof import('antd').Space;
    Spin: typeof import('antd').Spin;
    Tag: typeof import('antd').Tag;
    Typography: typeof import('antd').Typography;
  };
  zod: typeof import('zod').z;
  register(definition: ViewPluginDefinition): () => void;
};

export type ViewPlugin = {
  manifest: { id: string; version: string; apiVersion: string };
  setup(api: ViewPluginApi): void | Promise<void>;
  dispose?(): void;
};
