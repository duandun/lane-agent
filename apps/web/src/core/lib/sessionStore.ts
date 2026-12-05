import { Chat } from '@ai-sdk/react';
import {
  getToolName,
  isDynamicToolUIPart,
  isToolUIPart,
  lastAssistantMessageIsCompleteWithApprovalResponses,
} from 'ai';
import { LaneClientError } from '@lane/lane-client';
import type { LaneMessage } from '@lane/lane-protocol';
import { createStore, type StoreApi } from 'zustand/vanilla';
import { createLaneChatTransport } from '../hooks/useLaneChat';
import type { Client, Conn } from './client';
import { useAppStore, type PermissionMode, type SavedModel } from './store';

const PAGE_SIZE = 100;
/** 空闲会话最多保留这么多，超出后按最久未访问驱逐。 */
const MAX_IDLE_SESSIONS = 20;

export type SessionRunState = {
  phase: 'idle' | 'running' | 'error';
  /** 是否有等待用户决定的工具审批。 */
  hasApproval: boolean;
  /** 是否有等待用户回答的 question 表单。 */
  hasForm: boolean;
  pendingSteerTexts: readonly string[];
};

export const IDLE_RUN_STATE: SessionRunState = {
  phase: 'idle',
  hasApproval: false,
  hasForm: false,
  pendingSteerTexts: [],
};

export type SessionMeta = {
  /** 会话 id，同时是常驻 Chat 实例的 key。 */
  sessionID: string;
  /** 所属工作区目录；跨工作区切换时靠它定位。 */
  location?: string;
  /** 该会话选中的角色；空表示用默认角色。 */
  agentID: string | null;
  /** 该会话选中的模型；新建会话时从全局默认值初始化。 */
  model: SavedModel | null;
  /** 该会话的权限模式；新建会话时从全局默认值初始化。 */
  permissionMode: PermissionMode;
  /** 下一次请求的一次性参数：技能列表和重新生成的截断点。 */
  request: { skills?: string[]; truncateAfter?: string };
  /** 更早消息的分页游标；null 表示没有更早的了。 */
  olderCursor: string | null;
  /** 已登记、但还没确认送达的追问。 */
  pendingSteers: Array<{ id: string; text: string }>;
  /** 已经在消息里出现过的追问 id，用于判断哪些追问已送达。 */
  seenSteerIDs: Set<string>;
  /** 运行态，供左侧列表和当前会话订阅；不持久化。 */
  runState: SessionRunState;
  /** 第一页历史是否已经加载。 */
  hydrated: boolean;
  /** 进行中的第一次拉取，供并发打开复用，避免重复请求。 */
  hydrating: Promise<void> | null;
  /** 是否正在加载更早的一页。 */
  loadingOlder: boolean;
};

type SessionState = {
  /** 所有会话的元数据与运行态，按 sessionID 索引。 */
  sessions: Record<string, SessionMeta>;
  /** 当前可见的会话；其余会话的 Chat 仍在后台运行。 */
  activeID: string | null;
};

type SessionActions = {
  /** 取或创建会话条目，并挂上该会话常驻的 Chat。 */
  ensure(sessionID: string, location?: string): SessionMeta;
  /** 当前要订阅的 Chat；没有活动会话时回落到一个空闲 Chat。 */
  chatFor(sessionID: string | null): Chat<LaneMessage>;
  /** 切换当前可见会话；旧会话的流继续在后台消费。 */
  setActive(sessionID: string | null): void;
  /** 标记历史已经加载，避免重复拉第一页。 */
  markHydrated(sessionID: string): void;
  /** 首次打开会话时拉第一页；已有消息或正在运行的会话不覆盖。 */
  hydrate(sessionID: string): Promise<void>;
  /** 按游标加载更早的消息，只合并到该会话。 */
  loadOlder(sessionID: string): Promise<void>;
  /** 发送一轮消息；技能和附件清单随这次请求带上。 */
  send(
    sessionID: string,
    text: string,
    skills?: Array<{ id: string; name: string }>,
    files?: string[]
  ): Promise<boolean>;
  /** 向运行中的会话追问，登记待送达文本。 */
  steer(sessionID: string, text: string): Promise<boolean>;
  /** 截断到指定用户消息之后，重新生成回答。 */
  regenerate(sessionID: string, userMessageID: string): Promise<void>;
  /** 停止本轮运行，返回还没送达的追问文本。 */
  stop(sessionID: string): Promise<string[]>;
  /** 回复一次工具审批；由当前会话的消息触发下一轮请求。 */
  replyApproval(sessionID: string, approvalID: string, approved: boolean): void;
  /** 记录该会话选中的角色。 */
  setAgent(sessionID: string, agentID: string | null): void;
  /** 记录该会话选中的模型。 */
  setModel(sessionID: string, model: SavedModel | null): void;
  /** 记录该会话的权限模式。 */
  setPermissionMode(sessionID: string, mode: PermissionMode): void;
  /** 订阅「一轮运行结束」事件，返回取消订阅函数。 */
  onRunEnd(listener: (sessionID: string) => void): () => void;
  /** 停止并移除一个会话的 Chat 与本地状态。 */
  dispose(sessionID: string): void;
  /** 断开连接或更换凭据时清理全部会话。 */
  disposeAll(): void;
};

export type SessionStoreState = SessionState & SessionActions;

/** Chat 状态映射成列表展示的运行态。 */
export function runPhaseOf(
  status: 'submitted' | 'streaming' | 'ready' | 'error'
): SessionRunState['phase'] {
  if (status === 'error') return 'error';
  if (status === 'submitted' || status === 'streaming') return 'running';
  return 'idle';
}

function sameRunState(a: SessionRunState, b: SessionRunState): boolean {
  return (
    a.phase === b.phase &&
    a.hasApproval === b.hasApproval &&
    a.hasForm === b.hasForm &&
    a.pendingSteerTexts.length === b.pendingSteerTexts.length &&
    a.pendingSteerTexts.every((text, index) => text === b.pendingSteerTexts[index])
  );
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** 是否有等待用户允许/拒绝的工具审批。 */
export function hasApprovalRequest(messages: LaneMessage[]): boolean {
  return messages.some(
    (message) =>
      message.role === 'assistant' &&
      message.parts.some(
        (part) =>
          (isToolUIPart(part) || isDynamicToolUIPart(part)) && part.state === 'approval-requested'
      )
  );
}

/** 是否有等待用户回答的 question 表单。 */
export function hasFormRequest(messages: LaneMessage[]): boolean {
  return messages.some(
    (message) =>
      message.role === 'assistant' &&
      message.parts.some(
        (part) =>
          (isToolUIPart(part) || isDynamicToolUIPart(part)) &&
          getToolName(part) === 'question' &&
          part.state === 'input-available'
      )
  );
}

/** 这条消息里是否有等待用户的审批或 question 表单。 */
function hasPendingInteraction(messages: LaneMessage[]): boolean {
  return hasApprovalRequest(messages) || hasFormRequest(messages);
}

/**
 * 每个连接一个会话 store：zustand 保存所有会话的元数据与运行态，
 * Chat 实例放在非响应式的 Map 里；当前会话由 useChat({ chat }) 订阅。
 */
export function createSessionStore(conn: Conn, client: Client): StoreApi<SessionStoreState> {
  const chats = new Map<string, Chat<LaneMessage>>();
  const disposers = new Map<string, Array<() => void>>();
  const runEndListeners = new Set<(sessionID: string) => void>();

  /** 每个会话最近一次被访问的顺序，用于 LRU 驱逐。 */
  const lastUsed = new Map<string, number>();
  let accessSeq = 0;
  const touch = (sessionID: string) => lastUsed.set(sessionID, ++accessSeq);

  const idleChat = new Chat<LaneMessage>({
    id: 'lane-idle',
    transport: createLaneChatTransport<LaneMessage>({
      baseUrl: conn.baseUrl,
      token: conn.token,
      sessionID: '',
    }),
    sendAutomaticallyWhen: lastAssistantMessageIsCompleteWithApprovalResponses,
  });

  return createStore<SessionStoreState>()((set, get) => {
    /** 只更新指定会话的元数据；会话已被删除时忽略。 */
    function patchMeta(sessionID: string, patch: Partial<SessionMeta>): void {
      set((state) => {
        const meta = state.sessions[sessionID];
        if (!meta) return {};
        return { sessions: { ...state.sessions, [sessionID]: { ...meta, ...patch } } };
      });
    }

    /** 从 Chat 状态和待送达追问推导运行态；没变化就不写 store。 */
    function syncRunState(sessionID: string): void {
      const meta = get().sessions[sessionID];
      const chat = chats.get(sessionID);
      // 会话可能已经被删除、驱逐或断连清理。
      if (!meta || !chat) return;
      // submitted/streaming → running，error → error，其余 → idle。
      const phase = runPhaseOf(chat.status);
      const next: SessionRunState = {
        phase,
        hasApproval: hasApprovalRequest(chat.messages),
        hasForm: hasFormRequest(chat.messages),
        pendingSteerTexts: meta.pendingSteers.map((item) => item.text),
      };
      // 消息回调会节流触发，阶段和待送达追问都没变就不写 store。
      if (sameRunState(meta.runState, next)) return;
      // 只有从 running 转出才算本轮结束；idle→error 不算。
      const ended = meta.runState.phase === 'running' && next.phase !== 'running';
      patchMeta(sessionID, { runState: next });
      // 先写后发，监听器读到的已经是新状态。
      if (ended) {
        for (const listener of runEndListeners) listener(sessionID);
      }
    }

    /** 消息里已出现 steering-message 的追问算送达，从待送达列表移除。 */
    function reconcileSteers(sessionID: string): void {
      const meta = get().sessions[sessionID];
      const chat = chats.get(sessionID);
      if (!meta || !chat || !meta.pendingSteers.length) return;
      const pendingIDs = new Set(meta.pendingSteers.map((item) => item.id));
      const messages = chat.messages;
      for (let i = messages.length - 1; i >= 0 && pendingIDs.size > 0; i--) {
        const message = messages[i];
        if (message.role !== 'assistant') continue;
        for (const part of message.parts) {
          if (part.type === 'steering-message' && pendingIDs.delete(part.id)) {
            meta.seenSteerIDs.add(part.id);
          }
        }
      }
      if (pendingIDs.size !== meta.pendingSteers.length) {
        patchMeta(sessionID, {
          pendingSteers: meta.pendingSteers.filter((item) => !meta.seenSteerIDs.has(item.id)),
        });
      }
    }

    /** 本轮结束仍有未送达追问时，合并成一条普通消息补发；审批/表单挂起时不补。 */
    function flushSteers(sessionID: string): void {
      const meta = get().sessions[sessionID];
      const chat = chats.get(sessionID);
      if (!meta || !chat || !meta.pendingSteers.length) return;
      reconcileSteers(sessionID);
      const current = get().sessions[sessionID];
      if (!current || !current.pendingSteers.length) return;
      if (hasPendingInteraction(chat.messages)) return;
      if (chat.status !== 'ready') return;
      const leftovers = current.pendingSteers.filter((item) => !current.seenSteerIDs.has(item.id));
      if (!leftovers.length) return;
      for (const item of leftovers) current.seenSteerIDs.add(item.id);
      patchMeta(sessionID, { pendingSteers: [] });
      syncRunState(sessionID);
      void get()
        .send(sessionID, leftovers.map((item) => item.text).join('\n\n'))
        .catch(() => {});
    }

    /** step 上限提前结束本轮后重拉第一页；状态或消息已变就放弃，避免覆盖并发写入。 */
    async function refreshLatest(sessionID: string): Promise<void> {
      const meta = get().sessions[sessionID];
      const chat = chats.get(sessionID);
      if (!meta || !chat || chat.status !== 'ready') return;
      if (meta.pendingSteers.some((item) => !meta.seenSteerIDs.has(item.id))) return;
      const before = chat.messages;
      const page = await client.session.messages(sessionID, { limit: PAGE_SIZE });
      if (get().sessions[sessionID] !== meta || chat.status !== 'ready') return;
      if (chat.messages !== before) return;
      chat.messages = page.data;
      patchMeta(sessionID, { olderCursor: page.next, hydrated: true });
    }

    /** 空闲会话超过上限时，驱逐最久未访问且没有待处理交互/追问的条目。 */
    function evictIdle(): void {
      const { sessions, activeID } = get();
      const idle = Object.values(sessions).filter((meta) => {
        if (meta.sessionID === activeID) return false;
        const chat = chats.get(meta.sessionID);
        if (!chat || chat.status !== 'ready') return false;
        if (meta.pendingSteers.length > 0) return false;
        return !hasPendingInteraction(chat.messages);
      });
      if (idle.length <= MAX_IDLE_SESSIONS) return;
      idle
        .sort((a, b) => (lastUsed.get(a.sessionID) ?? 0) - (lastUsed.get(b.sessionID) ?? 0))
        .slice(0, idle.length - MAX_IDLE_SESSIONS)
        .forEach((meta) => get().dispose(meta.sessionID));
    }

    return {
      sessions: {},
      activeID: null,

      // 已有条目直接复用；否则建条目和常驻 Chat，并注册运行态回调。
      ensure: (sessionID, location) => {
        const existing = get().sessions[sessionID];
        if (existing) {
          if (location && !existing.location) patchMeta(sessionID, { location });
          return get().sessions[sessionID];
        }

        const app = useAppStore.getState();
        const meta: SessionMeta = {
          sessionID,
          location,
          agentID: null,
          model: app.model,
          permissionMode: app.permissionMode,
          request: {},
          olderCursor: null,
          pendingSteers: [],
          seenSteerIDs: new Set(),
          runState: IDLE_RUN_STATE,
          hydrated: false,
          hydrating: null,
          loadingOlder: false,
        };

        const chat = new Chat<LaneMessage>({
          id: sessionID,
          transport: createLaneChatTransport<LaneMessage>({
            baseUrl: conn.baseUrl,
            token: conn.token,
            sessionID,
            getRequest: () => {
              const app = useAppStore.getState();
              const current = get().sessions[sessionID];
              const request = current?.request ?? {};
              // 没给会话单独选模型时跟随全局默认。
              const model = current?.model ?? app.model;
              // truncateAfter 只对紧跟的那一次请求有效。
              if (request.truncateAfter)
                patchMeta(sessionID, { request: { skills: request.skills } });
              return {
                ...(model ? { model } : {}),
                ...(current?.agentID ? { agent: current.agentID } : {}),
                ...(request.skills ? { skills: request.skills } : {}),
                ...(request.truncateAfter ? { truncateAfter: request.truncateAfter } : {}),
                permissionMode: current?.permissionMode ?? app.permissionMode,
              };
            },
          }),
          sendAutomaticallyWhen: lastAssistantMessageIsCompleteWithApprovalResponses,
          onFinish: ({ isAbort, isError }) => {
            if (isAbort || isError) return;
            // 等内核把本轮消息（含持久化视图）落库后重拉一次，避免第三方视图要刷新才出现。
            void wait(250).then(() => refreshLatest(sessionID));
          },
        });

        chats.set(sessionID, chat);
        touch(sessionID);
        set((state) => ({ sessions: { ...state.sessions, [sessionID]: meta } }));

        // 保存取消订阅函数，dispose 时统一解绑，避免已删除的会话继续回调。
        disposers.set(sessionID, [
          // 消息变化（节流 250ms）：标记已送达的追问，并重算运行态。
          chat['~registerMessagesCallback'](() => {
            reconcileSteers(sessionID);
            syncRunState(sessionID);
          }, 250),
          // 状态变化：从运行中结束（完成/失败/挂起）时补发未送达的追问。
          chat['~registerStatusCallback'](() => {
            const wasRunning = get().sessions[sessionID]?.runState.phase === 'running';
            syncRunState(sessionID);
            const nowIdle = get().sessions[sessionID]?.runState.phase !== 'running';
            if (wasRunning && nowIdle) flushSteers(sessionID);
          }),
          // 出错时单独同步一次，保证该会话被标成 error。
          chat['~registerErrorCallback'](() => syncRunState(sessionID)),
        ]);

        syncRunState(sessionID);
        return meta;
      },

      // Chat 放在非响应式 Map 里，这里只负责取；没会话时用空闲 Chat 占位。
      chatFor: (sessionID) => (sessionID ? chats.get(sessionID) : undefined) ?? idleChat,

      // 只换订阅对象，不动任何 Chat；顺手记录访问顺序并驱逐超量的空闲会话。
      setActive: (sessionID) => {
        if (sessionID) touch(sessionID);
        set({ activeID: sessionID });
        evictIdle();
      },

      // 给外部一个显式的已加载标记，不触发拉取。
      markHydrated: (sessionID) => patchMeta(sessionID, { hydrated: true }),

      // 已有消息或正在流式时直接复用缓存；并发调用共用同一个 Promise。
      hydrate: async (sessionID) => {
        const meta = get().sessions[sessionID];
        const chat = chats.get(sessionID);
        if (!meta || !chat) return;

        // 已经有消息（缓存或流式结果）就直接复用，不再拉第一页。
        if (meta.hydrated || chat.messages.length > 0) {
          if (!meta.hydrated) patchMeta(sessionID, { hydrated: true });
          return;
        }
        // 同一会话并发打开时，共用进行中的请求。
        if (meta.hydrating) return meta.hydrating;
        // 正在流式生成时不能用 REST 覆盖实时消息，等空闲后再拉。
        if (chat.status !== 'ready') return;

        const loading = (async () => {
          try {
            const page = await client.session.messages(sessionID, { limit: PAGE_SIZE });
            // 请求期间会话被删除或开始运行，就丢弃这次结果。
            const latest = get().sessions[sessionID];
            const latestChat = chats.get(sessionID);
            if (!latest || !latestChat || latestChat.status !== 'ready') return;
            latestChat.messages = page.data;
            patchMeta(sessionID, { olderCursor: page.next, hydrated: true });
          } finally {
            patchMeta(sessionID, { hydrating: null });
          }
        })();
        patchMeta(sessionID, { hydrating: loading });
        return loading;
      },

      // 更早的一页只拼到列表前面，不动更新的消息。
      loadOlder: async (sessionID) => {
        const meta = get().sessions[sessionID];
        const chat = chats.get(sessionID);
        if (!meta || !chat || meta.loadingOlder || !meta.olderCursor) return;
        patchMeta(sessionID, { loadingOlder: true });
        try {
          const page = await client.session.messages(sessionID, {
            limit: PAGE_SIZE,
            cursor: meta.olderCursor,
          });
          const current = get().sessions[sessionID];
          const currentChat = chats.get(sessionID);
          if (!current || !currentChat) return;
          currentChat.messages = [...page.data, ...currentChat.messages];
          patchMeta(sessionID, { olderCursor: page.next });
        } finally {
          patchMeta(sessionID, { loadingOlder: false });
        }
      },

      // 组好 parts（可选的文件清单 + 正文）后交给会话自己的 Chat。
      send: async (sessionID, text, skills = [], files = []) => {
        const value = text.trim();
        const chat = chats.get(sessionID);
        if (!value || !chat || chat.status !== 'ready') return false;
        patchMeta(sessionID, { request: { skills: skills.map((skill) => skill.id) } });
        // 文件清单放在消息的第一个 text part，只给模型看；界面用 metadata.files 渲染标签。
        const parts: LaneMessage['parts'] = [];
        if (files.length) {
          parts.push({
            type: 'text',
            text: `已上传到工作目录：${files.map((name) => `\`${name}\``).join('、')}`,
            providerMetadata: { lane: { kind: 'files' } },
          });
        }
        parts.push({ type: 'text', text: value });
        await chat.sendMessage({
          parts,
          metadata: { created: Date.now(), skills, files },
        });
        return true;
      },

      // 先本地登记待送达，再重试送到内核；最终失败就撤回登记。
      steer: async (sessionID, text) => {
        const value = text.trim();
        const meta = get().sessions[sessionID];
        const chat = chats.get(sessionID);
        if (!value || !meta || !chat) return false;
        const running = chat.status === 'submitted' || chat.status === 'streaming';
        if (!running) return false;
        const id = crypto.randomUUID();
        patchMeta(sessionID, { pendingSteers: [...meta.pendingSteers, { id, text: value }] });
        syncRunState(sessionID);
        for (let attempt = 0; ; attempt++) {
          try {
            await client.session.steer(sessionID, { id, text: value });
            return true;
          } catch (error) {
            const retryable = error instanceof LaneClientError && error.retryable;
            const stillRunning = chat.status === 'submitted' || chat.status === 'streaming';
            if (!retryable || attempt >= 3 || !stillRunning) break;
            await wait(150 * (attempt + 1));
          }
        }
        const current = get().sessions[sessionID];
        if (current) {
          patchMeta(sessionID, {
            pendingSteers: current.pendingSteers.filter((item) => item.id !== id),
          });
          syncRunState(sessionID);
        }
        return false;
      },

      // 本地截断到该条用户消息，并让下一次请求带上一次性的 truncateAfter。
      regenerate: async (sessionID, userMessageID) => {
        const chat = chats.get(sessionID);
        if (!chat || chat.status !== 'ready') return;
        const messages = chat.messages;
        const index = messages.findIndex((message) => message.id === userMessageID);
        if (index < 0) return;
        chat.messages = messages.slice(0, index + 1);
        patchMeta(sessionID, { request: { truncateAfter: userMessageID } });
        await chat.sendMessage();
      },

      // 清空待送达追问，把文本交回输入框；同时通知内核中断。
      stop: async (sessionID) => {
        const meta = get().sessions[sessionID];
        const chat = chats.get(sessionID);
        if (!meta || !chat) return [];
        const leftovers = meta.pendingSteers
          .filter((item) => !meta.seenSteerIDs.has(item.id))
          .map((item) => item.text);
        for (const item of meta.pendingSteers) meta.seenSteerIDs.add(item.id);
        patchMeta(sessionID, { pendingSteers: [] });
        syncRunState(sessionID);
        await chat.stop();
        await client.session.interrupt(sessionID).catch(() => {});
        return leftovers;
      },

      // 交给 Chat 的 toolApproval 机制，下一轮请求由它自动补发。
      replyApproval: (sessionID, approvalID, approved) => {
        const chat = chats.get(sessionID);
        if (!chat) return;
        void chat.addToolApprovalResponse({ id: approvalID, approved });
      },

      // 角色按会话保存，后台任务继续用自己的角色。
      setAgent: (sessionID, agentID) => patchMeta(sessionID, { agentID }),

      // 模型按会话保存，后台任务继续用自己的模型。
      setModel: (sessionID, model) => patchMeta(sessionID, { model }),

      // 权限模式按会话保存，切回时恢复。
      setPermissionMode: (sessionID, mode) => patchMeta(sessionID, { permissionMode: mode }),

      // 一轮从 running 结束（完成/失败/挂起）时触发；后台会话也会触发。
      onRunEnd: (listener) => {
        runEndListeners.add(listener);
        return () => runEndListeners.delete(listener);
      },

      // 先解绑回调再删 Chat，避免后台回调写回已经删除的条目。
      dispose: (sessionID) => {
        const chat = chats.get(sessionID);
        for (const disposeFn of disposers.get(sessionID) ?? []) disposeFn();
        disposers.delete(sessionID);
        chats.delete(sessionID);
        lastUsed.delete(sessionID);
        void chat?.stop();
        set((state) => {
          const sessions = { ...state.sessions };
          delete sessions[sessionID];
          return {
            sessions,
            activeID: state.activeID === sessionID ? null : state.activeID,
          };
        });
      },

      // 断开连接或换凭据时逐个清理，空闲占位 Chat 也停掉。
      disposeAll: () => {
        for (const sessionID of [...chats.keys()]) get().dispose(sessionID);
        void idleChat.stop();
      },
    };
  });
}
