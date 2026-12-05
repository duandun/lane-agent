import type { PluginManifest } from './manifest';

export function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

/** 按插件 id 逐层覆盖；插件配置是一层对象，同名键后者覆盖前者。 */
export function mergePluginConfig(
  ...layers: Array<Record<string, unknown> | undefined>
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const layer of layers) {
    if (!layer) continue;
    for (const [id, value] of Object.entries(layer)) {
      out[id] = isRecord(out[id]) && isRecord(value) ? { ...out[id], ...value } : value;
    }
  }
  return out;
}

/**
 * 批次内按 manifest.dependencies 做稳定拓扑排序。
 * 依赖不在批次内或成环时保持原相对顺序，由 load() 报缺失依赖。
 */
export function orderByDependencies<T extends { manifest: PluginManifest }>(items: T[]): T[] {
  const byID = new Map<string, T>();
  for (const item of items) {
    if (!byID.has(item.manifest.id)) byID.set(item.manifest.id, item);
  }
  const ordered: T[] = [];
  const seen = new Set<T>();
  const visit = (item: T): void => {
    if (seen.has(item)) return;
    seen.add(item);
    for (const id of Object.keys(item.manifest.dependencies ?? {})) {
      const dependency = byID.get(id);
      if (dependency && dependency !== item) visit(dependency);
    }
    ordered.push(item);
  };
  for (const item of items) visit(item);
  return ordered;
}
