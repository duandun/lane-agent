import * as React from 'react';
import { Alert, Button, Card, Empty, Input, InputNumber, Space, Spin, Tag, Typography } from 'antd';
import { z } from 'zod';
import type { ComponentType } from 'react';
import type {
  LaneUiKit,
  ViewPlugin,
  ViewPluginApi,
  ViewPluginDefinition,
} from '@lane/lane-view-api';
import { isPluginLifecycle, pluginExportOf, runPluginSetup } from '@lane/lane-plugin/lifecycle';
import type { ViewComponentProps, ViewRegistry } from './views';

/** 宿主注入给插件的 UI 组件，保证和宿主共享同一个 antd 实例。 */
export const laneUiKit: LaneUiKit = {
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

export type ViewPluginSource = {
  /** 已解析的模块 URL；浏览器里是 http(s)，测试里可以是 file://。 */
  module: string;
  /** 内核插件 id；结果与诊断用，renderer 不再自带 manifest。 */
  id?: string;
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
  /** 连接切换时中止加载；已注册的部分由返回的 dispose 撤销。 */
  signal?: AbortSignal;
};

export type ViewPluginLoadSummary = {
  results: ViewPluginLoadResult[];
  /** 撤销本次加载的全部注册并调用 plugin.dispose；可重复调用。 */
  dispose: () => void;
};

export type ViewPluginHostConn = {
  baseUrl: string;
  token: string;
};

type PluginDiagnostics = {
  sources?: Array<{ id?: string; rendererUrl?: string }>;
};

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
  if (!isPluginLifecycle(candidate)) throw new Error('模块默认导出不是 ViewPlugin');
  return candidate as unknown as ViewPlugin;
}

/**
 * 启动期加载第三方视图插件；单个插件失败只回滚自己的注册，不影响其他插件。
 * render 只接收已校验的 props 和 status，不暴露会话、token 或工具句柄。
 */
export async function loadViewPlugins(
  sources: ViewPluginSource[],
  options: LoadViewPluginsOptions
): Promise<ViewPluginLoadSummary> {
  const ui = options.ui ?? laneUiKit;
  const results: ViewPluginLoadResult[] = [];
  const teardown: Array<() => void> = [];
  let disposed = false;

  for (const source of sources) {
    if (options.signal?.aborted) break;
    let plugin: ViewPlugin;
    try {
      const imported = await import(/* @vite-ignore */ source.module);
      plugin = validatePlugin(pluginExportOf(imported));
    } catch (error) {
      results.push({
        ...(source.id ? { id: source.id } : {}),
        module: source.module,
        status: 'failed',
        error: errorMessage(error),
      });
      continue;
    }
    if (options.signal?.aborted) break;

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
      runPluginSetup({
        setup: () => plugin.setup(api),
        disposers,
        dispose: () => plugin.dispose?.(),
      });
      teardown.push(() => {
        for (const dispose of disposers.splice(0).reverse()) dispose();
        try {
          plugin.dispose?.();
        } catch {
          // 关闭时的清理错误不再放大。
        }
      });
      results.push({
        ...(source.id ? { id: source.id } : {}),
        module: source.module,
        status: 'loaded',
      });
    } catch (error) {
      results.push({
        ...(source.id ? { id: source.id } : {}),
        module: source.module,
        status: 'failed',
        error: errorMessage(error),
      });
    }
  }

  return {
    results,
    dispose: () => {
      if (disposed) return;
      disposed = true;
      for (const dispose of teardown.splice(0).reverse()) dispose();
    },
  };
}

/** 超时和连接切换任一触发都中止请求。 */
function requestSignal(signal?: AbortSignal): AbortSignal {
  const timeout = AbortSignal.timeout(5_000);
  return signal ? AbortSignal.any([timeout, signal]) : timeout;
}

/**
 * 从内核发现并加载视图插件：先读 /v1/plugins 的 rendererUrl，再带 token 取回
 * 单文件 ESM，用 Blob URL 交给同一个 loader。单个插件失败只影响自己。
 */
export async function loadHostViewPlugins(
  conn: ViewPluginHostConn,
  options: LoadViewPluginsOptions
): Promise<ViewPluginLoadSummary> {
  const base = conn.baseUrl.replace(/\/+$/, '');
  const headers = { Authorization: `Bearer ${conn.token}` };
  let diagnostics: PluginDiagnostics;
  try {
    const response = await fetch(`${base}/v1/plugins`, {
      headers,
      signal: requestSignal(options.signal),
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    diagnostics = (await response.json()) as PluginDiagnostics;
  } catch (error) {
    return {
      results: [{ module: 'plugin-discovery', status: 'failed', error: errorMessage(error) }],
      dispose: () => {},
    };
  }

  const results: ViewPluginLoadResult[] = [];
  const teardowns: Array<() => void> = [];
  let disposed = false;
  for (const source of diagnostics.sources ?? []) {
    if (options.signal?.aborted) break;
    if (!source.id || !source.rendererUrl) continue;
    const moduleUrl = new URL(source.rendererUrl, `${base}/`).href;
    try {
      const response = await fetch(moduleUrl, {
        headers,
        signal: requestSignal(options.signal),
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const code = await response.text();
      const blob = URL.createObjectURL(new Blob([code], { type: 'text/javascript' }));
      try {
        const loaded = await loadViewPlugins([{ module: blob, id: source.id }], options);
        teardowns.push(loaded.dispose);
        results.push(...loaded.results);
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

  return {
    results,
    dispose: () => {
      if (disposed) return;
      disposed = true;
      for (const dispose of teardowns.splice(0).reverse()) dispose();
    },
  };
}
