import {
  CAPABILITIES,
  CAPABILITY_KEYS,
  type CapabilityDefinition,
  type CapabilityKey,
  type PluginRegistryKey,
} from './capabilities';
import { snapshotOf, type PluginSnapshot } from './diagnostics';
import type { Entry } from './entry';
import type { PluginKind } from './manifest';
import type { Disposer } from './lifecycle';
import type { Logger, Registry } from './types';

/** 插件条目、注册和诊断的唯一所有者；host 只负责加载编排。 */
export type PluginRegistry = {
  add(entry: Entry): void;
  get(id: string): Entry | undefined;
  has(id: string): boolean;
  ids(): string[];
  values(): IterableIterator<Entry>;
  remove(id: string): void;
  /** 只调用插件自身的 dispose，保留失败条目供诊断。 */
  dispose(entry: Entry): void;
  contextRegistries(
    entry: Entry,
    allow: (key: CapabilityKey) => boolean
  ): Record<PluginRegistryKey, Registry<unknown>>;
  snapshot(profile?: string): PluginSnapshot;
};

export function createPluginRegistry(logger: Logger): PluginRegistry {
  const entries = new Map<string, Entry>();

  function dispose(entry: Entry): void {
    if (!entry.setupAttempted || entry.disposed) return;
    entry.disposed = true;
    try {
      entry.plugin.dispose?.();
    } catch (error) {
      logger.error(`[plugin] ${entry.plugin.manifest.id} dispose 失败`, error);
    }
  }

  function remove(id: string): void {
    const entry = entries.get(id);
    if (!entry) return;
    for (const disposer of entry.disposers.splice(0).reverse()) disposer();
    dispose(entry);
    entries.delete(id);
  }

  /** 六种能力唯一的注册路径：校验 → 唯一性 → 落库 → disposer。 */
  function register<T>(entry: Entry, key: CapabilityKey, item: T): Disposer {
    if (entry.status !== 'loaded' || entry.disposed) {
      throw new Error('插件已卸载，不能继续注册');
    }
    const definition = CAPABILITIES[key] as CapabilityDefinition<T>;
    const value = definition.validate ? definition.validate(item) : item;
    const uniqueOf = definition.unique;
    if (uniqueOf) {
      const unique = uniqueOf(value);
      const owner = [...entries.values()].find((other) =>
        (other.registrations[key] as T[]).some((existing) => uniqueOf(existing) === unique)
      );
      if (owner) throw new Error(`${definition.label}重复注册：${unique}`);
    }
    const items = entry.registrations[key] as T[];
    items.push(value);
    let active = true;
    const disposer = () => {
      if (!active) return;
      active = false;
      const index = items.indexOf(value);
      if (index >= 0) items.splice(index, 1);
      const disposerIndex = entry.disposers.indexOf(disposer);
      if (disposerIndex >= 0) entry.disposers.splice(disposerIndex, 1);
    };
    entry.disposers.push(disposer);
    return disposer;
  }

  function capabilityRegistry<T>(entry: Entry, key: CapabilityKey): Registry<T> {
    return {
      register: (item) => register(entry, key, item),
      list: () => [...(entry.registrations[key] as T[])],
    };
  }

  function denied<T>(pluginID: string, capability: PluginKind): Registry<T> {
    return {
      register: () => {
        throw new Error(`插件 ${pluginID} 未声明 ${capability} 能力，不能注册`);
      },
      list: () => [],
    };
  }

  function contextRegistries(
    entry: Entry,
    allow: (key: CapabilityKey) => boolean
  ): Record<PluginRegistryKey, Registry<unknown>> {
    return Object.fromEntries(
      CAPABILITY_KEYS.map((key) => [
        (CAPABILITIES[key] as CapabilityDefinition<unknown>).contextKey,
        allow(key) ? capabilityRegistry(entry, key) : denied(entry.plugin.manifest.id, key),
      ])
    ) as Record<PluginRegistryKey, Registry<unknown>>;
  }

  return {
    add: (entry) => {
      entries.set(entry.plugin.manifest.id, entry);
    },
    get: (id) => entries.get(id),
    has: (id) => entries.has(id),
    ids: () => [...entries.keys()],
    values: () => entries.values(),
    remove,
    dispose,
    contextRegistries,
    snapshot: (profile) => snapshotOf(entries.values(), profile),
  };
}
