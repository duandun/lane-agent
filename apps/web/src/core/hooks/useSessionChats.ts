import { useEffect, useEffectEvent } from 'react';
import { useChat } from '@ai-sdk/react';
import { useStore } from 'zustand';
import type { LaneMessage } from '@lane/lane-protocol';
import type { SessionMeta, SessionStoreState } from '../lib/sessionStore';
import type { StoreApi } from 'zustand/vanilla';

/** 当前会话的 Chat 订阅；切换 activeID 只是换一个外部 Chat，旧流继续在后台消费。 */
export function useSessionChat(store: StoreApi<SessionStoreState>, sessionID: string | null) {
  return useChat<LaneMessage>({ chat: store.getState().chatFor(sessionID) });
}

/** 当前会话的元数据切片；后台会话的更新也会触发重新渲染。 */
export function useSessionMeta(
  store: StoreApi<SessionStoreState>,
  sessionID: string | null
): SessionMeta | undefined {
  return useStore(store, (state) => (sessionID ? state.sessions[sessionID] : undefined));
}

/** 当前激活的会话 id；由 store 统一维护。 */
export function useActiveSessionID(store: StoreApi<SessionStoreState>): string | null {
  return useStore(store, (state) => state.activeID);
}

/** 所有会话的元数据切片；左侧列表用它渲染运行态标记。 */
export function useSessionMetas(store: StoreApi<SessionStoreState>): Record<string, SessionMeta> {
  return useStore(store, (state) => state.sessions);
}

/** 订阅所有会话的「运行结束」事件；后台会话结束也会触发。 */
export function useRunEnded(
  store: StoreApi<SessionStoreState>,
  onEnd: (sessionID: string, location?: string) => void
): void {
  // Effect Event：监听器只注册一次，回调始终拿到最新的 onEnd。
  const onRunEnd = useEffectEvent(onEnd);
  useEffect(
    () =>
      store.getState().onRunEnd((sessionID) => {
        onRunEnd(sessionID, store.getState().sessions[sessionID]?.location);
      }),
    [store]
  );
}
