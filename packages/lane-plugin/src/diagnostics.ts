import type { ViewSurface } from '@lane/lane-protocol';
import {
  CAPABILITIES,
  CAPABILITY_KEYS,
  labelOf,
  type CapabilityDefinition,
  type CapabilityKey,
  type PluginRegistryKey,
} from './capabilities';
import type { Entry, PluginStatus } from './entry';
import { PLUGIN_API_VERSION, type PluginKind } from './manifest';
import type { KernelViewDefinition } from './types';

/** 诊断快照里的单个插件。 */
export type PluginSnapshotEntry = {
  id: string;
  version: string;
  kinds: PluginKind[];
  status: PluginStatus;
  /** 加载失败原因；loaded 时没有。 */
  error?: string;
  /** 能力分组 → 已注册项名称。 */
  registrations: Record<PluginRegistryKey, string[]>;
  /** 视图元数据；没有视图时为空数组。 */
  views: Array<{ kind: string; version: number; surface: ViewSurface }>;
};

/** /v1/plugins 返回的诊断快照。 */
export type PluginSnapshot = {
  /** 宿主实现的插件 API 版本。 */
  apiVersion: string;
  /** 当前加载的 profile；手动逐个 load 时为 undefined。 */
  profile?: string;
  plugins: PluginSnapshotEntry[];
};

/** 只读诊断：从 entries 派生，不改宿主状态。 */
export function snapshotOf(entries: Iterable<Entry>, profile?: string): PluginSnapshot {
  const names = <T>(entry: Entry, key: CapabilityKey): string[] => {
    const definition = CAPABILITIES[key] as CapabilityDefinition<T>;
    return (entry.registrations[key] as T[]).map((item, index) =>
      definition.nameOf ? definition.nameOf(item) : labelOf(item, index)
    );
  };
  return {
    apiVersion: PLUGIN_API_VERSION,
    ...(profile ? { profile } : {}),
    plugins: [...entries].map((entry) => {
      const kinds = entry.plugin.manifest.kinds ?? [];
      return {
        id: entry.plugin.manifest.id,
        version: entry.plugin.manifest.version,
        kinds,
        status: entry.status,
        ...(entry.error ? { error: entry.error.message } : {}),
        registrations: Object.fromEntries(
          CAPABILITY_KEYS.map((key) => {
            const definition = CAPABILITIES[key] as CapabilityDefinition<unknown>;
            return [definition.contextKey, names(entry, key)];
          })
        ) as Record<PluginRegistryKey, string[]>,
        views: (entry.registrations.view as KernelViewDefinition[]).map(
          ({ kind, version, surface }) => ({ kind, version, surface })
        ),
      };
    }),
  };
}
