import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { LaneMessage } from '@lane/lane-protocol';
import type { Client } from '../lib/client';
import type { Block, SessionMessageInfo, StepInfo } from '../lib/blocks';
import { toSessionMessageInfo } from '../lib/laneBlocks';
import { buildTrajectory, mergeMessagePages } from '../lib/trajectory';

const PAGE_SIZE = 200;

/**
 * 轨迹视图的消息快照：独立于聊天的分页窗口，用 next 游标加载更早页面；
 * 运行结束后把最新一页合并回来，流式尾部由 blocks 提供。
 */
export function useTrajectory(input: {
  client: Client;
  sessionID: string | null;
  blocks: Block[];
  steps: Record<string, StepInfo>;
  busy: boolean;
  revision: number;
}) {
  const { client, sessionID, blocks, steps, busy, revision } = input;
  const [messages, setMessages] = useState<SessionMessageInfo[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [ready, setReady] = useState(false);
  const wasBusy = useRef(false);

  const loadPage = useCallback(
    async (next?: string) => {
      if (!sessionID) return { data: [] as LaneMessage[], next: null as string | null };
      return client.session.messages(sessionID, {
        limit: PAGE_SIZE,
        ...(next ? { cursor: next } : {}),
      });
    },
    [client, sessionID]
  );

  useEffect(() => {
    let cancelled = false;
    setMessages([]);
    setCursor(null);
    setReady(false);
    wasBusy.current = false;
    if (!sessionID) return;

    async function loadInitial() {
      try {
        const page = await loadPage();
        if (cancelled) return;
        setMessages(page.data.map(toSessionMessageInfo));
        setCursor(page.next);
      } catch {
        // 拉取失败时保留空快照，页面仍可用实时尾部展示当前运行。
      } finally {
        if (!cancelled) setReady(true);
      }
    }
    void loadInitial();

    return () => {
      cancelled = true;
    };
  }, [sessionID, revision, loadPage]);

  // 一轮执行结束后把最新一页合并回来；已加载的更早页面不受影响。
  useEffect(() => {
    if (!sessionID) return;
    if (busy) {
      wasBusy.current = true;
      return;
    }
    if (!wasBusy.current) return;
    wasBusy.current = false;
    let cancelled = false;
    async function mergeLatest() {
      try {
        const page = await loadPage();
        if (cancelled) return;
        setMessages((current) =>
          mergeMessagePages(current, page.data.map(toSessionMessageInfo))
        );
      } catch {
        // 保留旧快照。
      }
    }
    void mergeLatest();
    return () => {
      cancelled = true;
    };
  }, [busy, sessionID, loadPage]);

  const loadOlder = useCallback(async () => {
    if (!sessionID || !cursor || loadingOlder) return;
    setLoadingOlder(true);
    try {
      const page = await loadPage(cursor);
      setMessages((current) => mergeMessagePages(current, page.data.map(toSessionMessageInfo)));
      setCursor(page.next);
    } catch {
      // 网络失败时保留当前游标，用户可以重试。
    } finally {
      setLoadingOlder(false);
    }
  }, [sessionID, cursor, loadingOlder, loadPage]);

  const contextMessages = useMemo<SessionMessageInfo[]>(() => {
    const latest = [...messages].reverse().find((message) => message.type === 'assistant');
    const labels = (latest as { context?: string[] } | undefined)?.context ?? [];
    return labels.map((label, index) => ({
      id: `context:${index}`,
      type: 'system',
      text: label,
      time: { created: latest?.time.created ?? 0 },
    }));
  }, [messages]);

  const trajectory = useMemo(
    () => buildTrajectory({ messages, steps, liveBlocks: blocks, contextMessages }),
    [messages, steps, blocks, contextMessages]
  );

  return {
    trajectory,
    messages,
    ready,
    hasMore: cursor !== null,
    loadingOlder,
    loadOlder,
  };
}
