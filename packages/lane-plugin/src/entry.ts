import { emptyRegistrations, type CapabilityKey } from './capabilities';
import type { Disposer } from './lifecycle';
import type { LanePlugin } from './types';

/** 插件在宿主里的状态。 */
export type PluginStatus = 'loaded' | 'failed';

export type Entry = {
  plugin: LanePlugin;
  status: PluginStatus;
  error?: Error;
  registrations: Record<CapabilityKey, unknown[]>;
  disposers: Disposer[];
  /** setup 是否真正执行过；校验失败的条目不应调用 dispose。 */
  setupAttempted: boolean;
  disposed: boolean;
};

export function makeEntry(plugin: LanePlugin, status: PluginStatus, error?: Error): Entry {
  return {
    plugin,
    status,
    ...(error ? { error } : {}),
    registrations: emptyRegistrations(),
    disposers: [],
    setupAttempted: false,
    disposed: false,
  };
}
