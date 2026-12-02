import { useCallback, useEffect, useRef, useState } from 'react';
import type { SessionInfo } from '@lane/lane-protocol';
import type { LaneClient } from '../lib/laneClient';
import { useAppStore } from '../lib/store';
import { mergeSessionPages, workspaceOf, type Workspace } from '../lib/workspaces';

/** 服务端只在本页有数据时返回 next；不满一页就说明到底了。 */
const PAGE_SIZE = 30;

export type WorkspaceSessions = {
  list: SessionInfo[];
  cursor: string | null;
  loading: boolean;
};

/**
 * 左侧工作区数据：本地已知工作区 + 按 canonical location 懒加载的会话。
 * 工作区 id 就是 directory，不再依赖服务端 project 概念。
 */
export function useWorkspaces(client: LaneClient, currentLocation: string | null) {
  const known = useAppStore((state) => state.knownWorkspaces);
  const labels = useAppStore((state) => state.workspaceLabels);
  const addWorkspace = useAppStore((state) => state.addWorkspace);
  const [sessions, setSessions] = useState<Record<string, WorkspaceSessions>>({});
  const [expanded, setExpanded] = useState<string[]>([]);
  const sessionsRef = useRef(sessions);

  useEffect(() => {
    sessionsRef.current = sessions;
  }, [sessions]);

  const projects = (() => {
    const ids = [...known];
    if (currentLocation && !ids.includes(currentLocation)) ids.push(currentLocation);
    return ids.map((location) => workspaceOf(location, labels[location]));
  })();

  const refreshProjects = useCallback(async () => {
    if (currentLocation) addWorkspace(currentLocation);
  }, [currentLocation, addWorkspace]);

  const loadSessions = useCallback(
    async (location: string, more = false) => {
      const previous = sessionsRef.current[location];
      setSessions((current) => ({
        ...current,
        [location]: {
          list: previous?.list ?? [],
          cursor: previous?.cursor ?? null,
          loading: true,
        },
      }));
      try {
        const page = await client.session.list({
          location,
          limit: PAGE_SIZE,
          archived: false,
          ...(more && previous?.cursor ? { cursor: previous.cursor } : {}),
        });
        setSessions((current) => {
          const base = more ? (current[location]?.list ?? []) : [];
          return {
            ...current,
            [location]: {
              list: mergeSessionPages(base, page.data),
              cursor: page.next,
              loading: false,
            },
          };
        });
      } catch {
        setSessions((current) => ({
          ...current,
          [location]: {
            list: current[location]?.list ?? [],
            cursor: current[location]?.cursor ?? null,
            loading: false,
          },
        }));
      }
    },
    [client]
  );

  const refreshProject = useCallback(
    (location: string) => loadSessions(location, false),
    [loadSessions]
  );

  const loadMore = useCallback(
    (location: string) => loadSessions(location, true),
    [loadSessions]
  );

  const toggle = useCallback(
    (location: string) => {
      setExpanded((current) => {
        if (current.includes(location)) return current.filter((id) => id !== location);
        void loadSessions(location, false);
        return [...current, location];
      });
    },
    [loadSessions]
  );

  const focusProject = useCallback(
    (location: string) => {
      addWorkspace(location);
      setExpanded((current) => (current.includes(location) ? current : [...current, location]));
      void loadSessions(location, false);
    },
    [addWorkspace, loadSessions]
  );

  return {
    projects: projects as Workspace[],
    sessions,
    expanded,
    toggle,
    loadMore,
    refreshProjects,
    refreshProject,
    focusProject,
  };
}
