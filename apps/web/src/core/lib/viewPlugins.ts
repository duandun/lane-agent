import * as React from 'react';
import { Alert, Button, Card, Empty, Input, InputNumber, Space, Spin, Tag, Typography } from 'antd';
import { z } from 'zod';
import type { ComponentType, ReactNode } from 'react';
import type { ToolStatus } from './blocks';
import type { ViewComponentProps, ViewRegistry } from './views';

/** 渲染端视图插件 API 主版本；插件 manifest 必须与它一致。 */
export const VIEW_PLUGIN_API_VERSION = '1';

/** 宿主注入给插件的 UI 组件，保证和宿主共享同一个 antd 实例。 */
export const laneUiKit = {
  Alert,
  Button,
  Card,
  Empty,
  Input,
  InputNumber,
  Space,
  Spin,
  Tag,
  Typography,
};
export type LaneUiKit = typeof laneUiKit;

export type ViewPluginManifest = {
  id: string;
  version: string;
  apiVersion: string;
};

export type ViewPluginRenderContext = { status: ToolStatus };

/** 插件注册的数据驱动视图：只读 props，render 不许做 I/O。 */
export type ViewPluginDefinition = {
  kind: string;
  version: number;
  surface: 'card' | 'activity';
  propsSchema: z.ZodType;
  render(props: Record<string, unknown>, context: ViewPluginRenderContext): ReactNode;
};

export type ViewPluginApi = {
  React: typeof React;
  /** 宿主注入的 antd 组件，和宿主共享同一个实例和主题。 */
  ui: LaneUiKit;
  /** 宿主注入的 zod，用于声明 propsSchema。 */
  zod: typeof z;
  register(definition: ViewPluginDefinition): () => void;
};

export type ViewPlugin = {
  manifest: ViewPluginManifest;
  setup(api: ViewPluginApi): void | Promise<void>;
  dispose?(): void;
};

export type ViewPluginSource = {
  /** 已解析的模块 URL；浏览器里是 http(s)，测试里可以是 file://。 */
  module: string;
};

export type ViewPluginLoadResult = {
  id?: string;
  module: string;
  status: 'loaded' | 'failed';
  error?: string;
};

export type LoadViewPluginsOptions = {
  registry: ViewRegistry;
  ui?: LaneUiKit;
};

export type ViewPluginHostConn = {
  baseUrl: string;
  token: string;
};

type PluginDiagnostics = {
  sources?: Array<{ id?: string; rendererUrl?: string }>;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function validateDefinition(definition: ViewPluginDefinition): void {
  if (!definition || typeof definition !== 'object') throw new Error('视图定义不合法');
  if (typeof definition.kind !== 'string' || !definition.kind) {
    throw new Error('视图 kind 不合法');
  }
  if (!Number.isInteger(definition.version) || definition.version <= 0) {
    throw new Error('视图 version 必须为正整数');
  }
  if (definition.surface !== 'card' && definition.surface !== 'activity') {
    throw new Error('视图 surface 不合法');
  }
  if (typeof definition.propsSchema?.safeParse !== 'function') {
    throw new Error('视图 propsSchema 必须是 schema');
  }
  if (typeof definition.render !== 'function') throw new Error('视图 render 必须是函数');
}

function validatePlugin(candidate: unknown): ViewPlugin {
  if (
    !isRecord(candidate) ||
    !isRecord(candidate.manifest) ||
    typeof candidate.setup !== 'function'
  ) {
    throw new Error('模块默认导出不是 ViewPlugin');
  }
  const manifest = candidate.manifest;
  if (typeof manifest.id !== 'string' || !manifest.id) throw new Error('插件 id 不合法');
  if (typeof manifest.version !== 'string' || !manifest.version) {
    throw new Error('插件 version 不合法');
  }
  if (manifest.apiVersion !== VIEW_PLUGIN_API_VERSION) {
    throw new Error(`视图插件 API 版本不兼容：需要 ${VIEW_PLUGIN_API_VERSION}`);
  }
  return candidate as unknown as ViewPlugin;
}

/**
 * 启动期加载第三方视图插件；单个插件失败只回滚自己的注册，不影响其他插件。
 * render 只接收已校验的 props 和 status，不暴露会话、token 或工具句柄。
 */
export async function loadViewPlugins(
  sources: ViewPluginSource[],
  options: LoadViewPluginsOptions
): Promise<ViewPluginLoadResult[]> {
  const ui = options.ui ?? laneUiKit;
  const results: ViewPluginLoadResult[] = [];

  for (const source of sources) {
    let plugin: ViewPlugin;
    try {
      const imported = await import(/* @vite-ignore */ source.module);
      plugin = validatePlugin(
        isRecord(imported) && 'default' in imported ? imported.default : imported
      );
    } catch (error) {
      results.push({ module: source.module, status: 'failed', error: errorMessage(error) });
      continue;
    }

    const disposers: Array<() => void> = [];
    try {
      const api: ViewPluginApi = {
        React,
        ui,
        zod: z,
        register: (definition) => {
          validateDefinition(definition);
          if (options.registry.get(definition.kind, definition.version)) {
            throw new Error(`视图重复注册：${definition.kind}@${definition.version}`);
          }
          const component: ComponentType<ViewComponentProps> = (props) =>
            definition.render(props.descriptor.props, { status: props.status });
          const dispose = options.registry.register({
            kind: definition.kind,
            version: definition.version,
            surface: definition.surface,
            propsSchema: definition.propsSchema,
            component,
          });
          disposers.push(dispose);
          return dispose;
        },
      };
      await plugin.setup(api);
      results.push({ id: plugin.manifest.id, module: source.module, status: 'loaded' });
    } catch (error) {
      for (const dispose of disposers.splice(0).reverse()) dispose();
      try {
        plugin.dispose?.();
      } catch {
        // 失败回滚时插件的清理错误不再放大。
      }
      results.push({
        id: plugin.manifest.id,
        module: source.module,
        status: 'failed',
        error: errorMessage(error),
      });
    }
  }

  return results;
}

/**
 * 从内核发现并加载视图插件：先读 /v1/plugins 的 rendererUrl，再带 token 取回
 * 单文件 ESM，用 Blob URL 交给同一个 loader。单个插件失败只影响自己。
 */
export async function loadHostViewPlugins(
  conn: ViewPluginHostConn,
  options: LoadViewPluginsOptions
): Promise<ViewPluginLoadResult[]> {
  const base = conn.baseUrl.replace(/\/+$/, '');
  const headers = { Authorization: `Bearer ${conn.token}` };
  let diagnostics: PluginDiagnostics;
  try {
    const response = await fetch(`${base}/v1/plugins`, {
      headers,
      signal: AbortSignal.timeout(5_000),
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    diagnostics = (await response.json()) as PluginDiagnostics;
  } catch (error) {
    return [{ module: 'plugin-discovery', status: 'failed', error: errorMessage(error) }];
  }

  const results: ViewPluginLoadResult[] = [];
  for (const source of diagnostics.sources ?? []) {
    if (!source.id || !source.rendererUrl) continue;
    const moduleUrl = new URL(source.rendererUrl, `${base}/`).href;
    try {
      const response = await fetch(moduleUrl, {
        headers,
        signal: AbortSignal.timeout(5_000),
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const code = await response.text();
      const blob = URL.createObjectURL(new Blob([code], { type: 'text/javascript' }));
      try {
        results.push(...(await loadViewPlugins([{ module: blob }], options)));
      } finally {
        URL.revokeObjectURL(blob);
      }
    } catch (error) {
      results.push({
        id: source.id,
        module: source.rendererUrl,
        status: 'failed',
        error: errorMessage(error),
      });
    }
  }
  return results;
}
