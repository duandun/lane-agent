/** lane.json 里的一条插件来源；module 由调用方解析成绝对路径。 */
export type PluginEntryLike = {
  module: string;
  [key: string]: unknown;
};

/**
 * 合并插件条目：按 module 去重，后出现的覆盖先出现的。
 * 复用 Map 的插入顺序，覆盖时保留原位置。
 */
export function mergePluginEntries<T extends { module: string }>(
  base?: T[],
  extra?: T[]
): T[] | undefined {
  const entries = new Map<string, T>();
  for (const entry of [...(base ?? []), ...(extra ?? [])]) {
    entries.set(entry.module, entry);
  }
  return entries.size > 0 ? [...entries.values()] : undefined;
}

/** 往 plugins 配置里加一条来源；保留 entries 之外的其他字段。 */
export function addPluginEntry<T extends { module: string }, C extends { entries?: T[] }>(
  config: C,
  entry: T
): C {
  const base = Array.isArray(config.entries) ? config.entries : undefined;
  return { ...config, entries: mergePluginEntries(base, [entry]) ?? [] } as C;
}

/**
 * 解析 lane.json 文本：去掉 BOM、JSON.parse、要求根节点是对象。
 * 内核读配置和示例的注册脚本共用同一套规则。
 */
export function parseLaneConfigText(text: string): Record<string, unknown> {
  const raw = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const parsed: unknown = JSON.parse(raw);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('lane.json 根节点必须是对象');
  }
  return parsed as Record<string, unknown>;
}
