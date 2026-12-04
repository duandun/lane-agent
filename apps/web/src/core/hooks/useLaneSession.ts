import { useEffect, useRef, useState } from 'react';
import { getToolName, isDynamicToolUIPart, isToolUIPart } from 'ai';
import type { Client, Conn } from '../lib/client';
import { createSessionStore } from '../lib/sessionStore';
import { useAppStore, type PermissionMode, type SavedModel } from '../lib/store';
import { bootAction, displayModel } from '../lib/sessionBootstrap';
import {
  blocksFromUIMessages,
  formsFromUIMessages,
  questionViewsFromUIMessages,
  stepsFromUIMessages,
} from '../lib/laneBlocks';
import { useActiveSessionID, useSessionChat, useSessionMeta } from './useSessionChats';

export type ApprovalRequest = {
  id: string;
  sessionID: string;
  toolName: string;
  input: unknown;
};

/** 渲染端会话状态：每个 session 一个常驻 Chat，当前会话由 store 的 activeID 订阅。 */
export function useLaneSession({
  client,
  conn,
  location,
}: {
  client: Client;
  conn: Conn;
  location: string;
}) {
  const loc = location || undefined;
  const [bootError, setBootError] = useState<string | null>(null);
  const defaultModel = useAppStore((state) => state.model);
  const defaultPermissionMode = useAppStore((state) => state.permissionMode);

  const [sessionStore] = useState(() => createSessionStore(conn, client));
  useEffect(() => () => sessionStore.getState().disposeAll(), [sessionStore]);

  const sessionID = useActiveSessionID(sessionStore);
  const meta = useSessionMeta(sessionStore, sessionID);
  const chat = useSessionChat(sessionStore, sessionID);
  const messages = chat.messages;
  const busy = chat.status === 'submitted' || chat.status === 'streaming';
  const openSeq = useRef(0);

  async function open(id: string, owner?: string) {
    const seq = ++openSeq.current;
    sessionStore.getState().ensure(id, owner);
    await sessionStore.getState().hydrate(id);
    if (seq !== openSeq.current) return;
    sessionStore.getState().setActive(id);
  }

  const pendingOpen = useAppStore((state) => state.pending);
  const setPending = useAppStore((state) => state.setPending);
  const pendingRef = useRef(pendingOpen);
  useEffect(() => {
    pendingRef.current = pendingOpen;
  }, [pendingOpen]);

  useEffect(() => {
    let cancelled = false;
    setBootError(null);
    async function bootstrap() {
      try {
        const action = bootAction(pendingRef.current);
        if (pendingRef.current) setPending(null);
        if (action.kind === 'open') {
          await open(action.sessionID, loc);
          return;
        }
        if (action.kind === 'create') {
          const session = await client.session.create(loc ? { location: loc } : {});
          if (!cancelled) await open(session.id, loc);
          return;
        }
        const page = await client.session.list({
          ...(loc ? { location: loc } : {}),
          limit: 1,
          archived: false,
        });
        if (cancelled) return;
        if (page.data[0]) await open(page.data[0].id, loc);
        else {
          const session = await client.session.create(loc ? { location: loc } : {});
          if (!cancelled) await open(session.id, loc);
        }
      } catch (cause) {
        if (!cancelled) {
          setBootError(cause instanceof Error ? cause.message : String(cause));
        }
      }
    }
    void bootstrap();
    return () => {
      cancelled = true;
    };
  }, [client, location, sessionStore, setPending]);

  async function selectSession(id: string, owner?: string) {
    await open(id, owner);
  }

  async function newSession() {
    const session = await client.session.create(loc ? { location: loc } : {});
    sessionStore.getState().ensure(session.id, session.location || loc);
    sessionStore.getState().markHydrated(session.id);
    sessionStore.getState().setActive(session.id);
  }

  async function send(
    text: string,
    skills: Array<{ id: string; name: string }> = [],
    files: string[] = []
  ) {
    const active = sessionStore.getState().activeID;
    if (active) await sessionStore.getState().send(active, text, skills, files);
  }

  async function steer(text: string): Promise<boolean> {
    const active = sessionStore.getState().activeID;
    return active ? sessionStore.getState().steer(active, text) : false;
  }

  async function regenerate(userMessageID: string) {
    const active = sessionStore.getState().activeID;
    if (active) await sessionStore.getState().regenerate(active, userMessageID);
  }

  /** 停止本轮；返回尚未送达的追问文本，由调用方放回输入框。 */
  async function stop(): Promise<string[]> {
    const active = sessionStore.getState().activeID;
    return active ? sessionStore.getState().stop(active) : [];
  }

  async function renameSession(id: string, title: string) {
    await client.session.update(id, { title });
  }

  async function deleteSession(id: string) {
    const state = sessionStore.getState();
    const wasActive = state.activeID === id;
    const location = state.sessions[id]?.location ?? loc;
    await client.session.delete(id);
    state.dispose(id);
    if (!wasActive) return;
    // 优先打开同工作区最近的一条，避免删完立刻又冒出一个「新会话」。
    try {
      const page = await client.session.list({
        ...(location ? { location } : {}),
        limit: 1,
        archived: false,
      });
      const next = page.data[0];
      if (next) {
        await open(next.id, next.location || location);
        return;
      }
    } catch {
      // 列表失败就退回新建，至少保证有一个可用的会话。
    }
    await newSession();
  }

  async function loadOlderMessages() {
    const active = sessionStore.getState().activeID;
    if (active) await sessionStore.getState().loadOlder(active);
  }

  /** 改当前会话的模型，同时记成全局默认，供新建会话初始化。 */
  function selectModel(model: SavedModel | null) {
    const active = sessionStore.getState().activeID;
    if (active) sessionStore.getState().setModel(active, model);
    useAppStore.getState().setModel(model);
  }

  /** 改当前会话的权限模式，同时记成全局默认。 */
  function selectPermissionMode(mode: PermissionMode) {
    const active = sessionStore.getState().activeID;
    if (active) sessionStore.getState().setPermissionMode(active, mode);
    useAppStore.getState().setPermissionMode(mode);
  }

  const queue: ApprovalRequest[] = messages.flatMap((message) => {
    if (message.role !== 'assistant') return [];
    return message.parts.flatMap((part) => {
      if (
        (!isToolUIPart(part) && !isDynamicToolUIPart(part)) ||
        part.state !== 'approval-requested'
      ) {
        return [];
      }
      return [
        {
          id: part.approval?.id ?? part.toolCallId,
          sessionID: sessionID ?? '',
          toolName: getToolName(part),
          input: part.input,
        },
      ];
    });
  });

  function reply(decision: 'once' | 'always' | 'reject') {
    const request = queue[0];
    const active = sessionStore.getState().activeID;
    if (!request || !active) return;
    sessionStore.getState().replyApproval(active, request.id, decision !== 'reject');
  }

  async function replyForm(answer: Record<string, unknown>) {
    const form = formsFromUIMessages(messages)[0];
    if (!form || !sessionID) return;
    await client.form.reply(sessionID, form.id, { formID: form.id, answer: answer as any });
  }

  async function cancelForm() {
    const form = formsFromUIMessages(messages)[0];
    if (!form || !sessionID) return;
    await client.form.reply(sessionID, form.id, { formID: form.id, cancel: true });
  }

  const questions = questionViewsFromUIMessages(messages);
  const forms = questions.map((question) => question.form);
  const status = chat.error || bootError ? 'offline' : sessionID ? 'online' : 'connecting';

  return {
    sessionID,
    workspaceID: location,
    messages,
    blocks: blocksFromUIMessages(messages),
    steps: stepsFromUIMessages(messages),
    forms,
    questionView: questions[0]?.view,
    queue,
    status,
    busy,
    activity: busy ? 'thinking' : 'idle',
    error: chat.error?.message ?? bootError,
    clearError: () => {
      chat.clearError();
      setBootError(null);
    },
    sessionStore,
    send,
    steer,
    pendingSteerTexts: meta?.runState.pendingSteerTexts ?? [],
    selectSession,
    newSession,
    renameSession,
    deleteSession,
    stop,
    reply,
    replyForm,
    cancelForm,
    regenerate,
    hasOlderMessages: meta ? meta.olderCursor !== null : false,
    loadingOlderMessages: meta?.loadingOlder ?? false,
    loadOlderMessages,
    model: displayModel(meta?.model ?? defaultModel, messages),
    permissionMode: meta?.permissionMode ?? defaultPermissionMode,
    agentID: meta?.agentID ?? null,
    setModel: selectModel,
    setPermissionMode: selectPermissionMode,
    setAgent: (id: string | null) => {
      const active = sessionStore.getState().activeID;
      if (active) sessionStore.getState().setAgent(active, id);
    },
  };
}
