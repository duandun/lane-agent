import type { SessionInfo } from '@lane/lane-protocol';

export type Workspace = { id: string; name: string; canonical: string };

/** 工作区身份就是 canonical directory；名字默认取最后一段。 */
export function workspaceOf(location: string, label?: string): Workspace {
  const fallback = location.split(/[\\/]/).filter(Boolean).pop() || location;
  return { id: location, name: label?.trim() || fallback, canonical: location };
}

/** 合并分页：保留旧顺序，按 id 去重后追加新项。 */
export function mergeSessionPages(current: SessionInfo[], page: SessionInfo[]): SessionInfo[] {
  const ids = new Set(current.map((item) => item.id));
  return [...current, ...page.filter((item) => !ids.has(item.id))];
}
