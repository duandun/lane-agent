import { useCallback, useEffect, useRef, useState } from 'react';
import type { Project, SessionInfo } from '@opencode/client';
import type { Client } from '../lib/client';
import { titleOf } from '../lib/title';

/** 服务端只要本页有数据就返回 next 游标，没法直接区分是否还有下一页；不满一页就说明到底了。 */
const PAGE_SIZE = 30;

export type WorkspaceSessions = {
  list: SessionInfo[];
  cursor: string | null;
  loading: boolean;
};

/**
 * 左侧工作区数据：项目列表 + 按工作区懒加载的会话。
 * 会话按 projectID 分组，和当前连接目录解耦；展开哪个工作区才拉哪个的会话。
 */
export function useWorkspaces(client: Client, currentProjectID: string | null) {
  const [projects, setProjects] = useState<Project[]>([]);
  const [sessions, setSessions] = useState<Record<string, WorkspaceSessions>>({});
  const [expanded, setExpanded] = useState<string[]>([]);
  const sessionsRef = useRef(sessions);

  // 旧版本把所有会话标题固定写成 Lane，这里用第一条提问在本地修正显示。
  // 不回写服务端：session.update 会顺带刷新 updated 时间，打乱历史排序。
  const derivedTitles = useRef(new Map<string, string>());
  const titleChecked = useRef(new Set<string>());

  useEffect(() => {
    sessionsRef.current = sessions;
  }, [sessions]);

  const refreshProjects = useCallback(async () => {
    try {
      const list = await client.project.list();
      // 保留已有顺序，只更新数据并追加新项目；切会话会反复刷新，不能让服务端的
      // 最近活跃排序把列表抖来抖去（新项目由 focusProject 排到第一位）。
      setProjects((current) => {
        const byID = new Map(list.map((project) => [project.id, project]));
        const kept = current
          .map((project) => byID.get(project.id))
          .filter((project): project is Project => project !== undefined);
        const known = new Set(current.map((project) => project.id));
        return [...kept, ...list.filter((project) => !known.has(project.id))];
      });
    } catch {
      // 工作区列表是辅助 UI，拉取失败不影响聊天。
    }
  }, [client]);

  useEffect(() => {
    void refreshProjects();
  }, [refreshProjects]);

  function deriveTitles(list: SessionInfo[]) {
    for (const session of list) {
      if (session.title?.trim() && session.title !== 'Lane') continue;
      if (titleChecked.current.has(session.id)) continue;
      titleChecked.current.add(session.id);
      void client.message
        .list({ sessionID: session.id, order: 'asc', limit: 50 })
        .then((response) => {
          const first = response.data.find((item) => item.type === 'user');
          const title = first?.type === 'user' && first.text.trim() ? titleOf(first.text) : '';
          derivedTitles.current.set(session.id, title);
          setSessions((current) => {
            const bucket = current[session.projectID];
            if (!bucket) return current;
            return {
              ...current,
              [session.projectID]: {
                ...bucket,
                list: bucket.list.map((item) =>
                  item.id === session.id ? { ...item, title } : item
                ),
              },
            };
          });
        })
        .catch(() => {});
    }
  }

  const loadSessions = useCallback(
    async (projectID: string, more = false) => {
      const previous = sessionsRef.current[projectID];
      setSessions((current) => ({
        ...current,
        [projectID]: {
          list: previous?.list ?? [],
          cursor: previous?.cursor ?? null,
          loading: true,
        },
      }));
      try {
        const response = await client.session.list({
          project: projectID,
          order: 'desc',
          limit: PAGE_SIZE,
          // 官方接口约定：parentID=null 只返回根会话；archived=false 排除归档会话。
          parentID: null,
          archived: false,
          cursor: more ? (previous?.cursor ?? undefined) : undefined,
        });
        const list = response.data.map((item) => {
          // 推导标题只补空标题；用户刚重命名的会话以服务端标题为准，不能被旧映射盖掉。
          const untitled = !item.title?.trim() || item.title === 'Lane';
          const derived = derivedTitles.current.get(item.id);
          return untitled && derived !== undefined ? { ...item, title: derived } : item;
        });
        const next = list.length < PAGE_SIZE ? null : (response.cursor?.next ?? null);
        setSessions((current) => {
          const base = more ? (current[projectID]?.list ?? []) : [];
          const ids = new Set(base.map((item) => item.id));
          return {
            ...current,
            [projectID]: {
              list: [...base, ...list.filter((item) => !ids.has(item.id))],
              cursor: next,
              loading: false,
            },
          };
        });
        deriveTitles(list);
      } catch {
        setSessions((current) => ({
          ...current,
          [projectID]: { ...(current[projectID] ?? { list: [], cursor: null }), loading: false },
        }));
      }
    },
    // deriveTitles 每次渲染都会重建，但它只依赖 ref 和稳定的 client。
    [client]
  );

  const refreshProject = useCallback(
    (projectID: string) => loadSessions(projectID),
    [loadSessions]
  );

  const loadMore = useCallback(
    (projectID: string) => loadSessions(projectID, true),
    [loadSessions]
  );

  const toggle = useCallback(
    (projectID: string) => {
      const open = expanded.includes(projectID);
      setExpanded(open ? expanded.filter((id) => id !== projectID) : [...expanded, projectID]);
      if (!open && !sessionsRef.current[projectID]) void loadSessions(projectID);
    },
    [expanded, loadSessions]
  );

  /** 把刚加入的工作区排到第一位并展开，已有会话时保留原顺序。 */
  const focusProject = useCallback(
    (projectID: string) => {
      setProjects((current) => {
        const target = current.find((item) => item.id === projectID);
        return target ? [target, ...current.filter((item) => item.id !== projectID)] : current;
      });
      setExpanded((current) => (current.includes(projectID) ? current : [...current, projectID]));
      if (!sessionsRef.current[projectID]) void loadSessions(projectID);
    },
    [loadSessions]
  );

  // 当前会话所在的工作区始终展开并加载。
  useEffect(() => {
    if (!currentProjectID) return;
    setExpanded((current) =>
      current.includes(currentProjectID) ? current : [...current, currentProjectID]
    );
    if (!sessionsRef.current[currentProjectID]) void loadSessions(currentProjectID);
  }, [currentProjectID, loadSessions]);

  return {
    projects,
    sessions,
    expanded,
    toggle,
    loadMore,
    focusProject,
    refreshProjects,
    refreshProject,
  };
}
