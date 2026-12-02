import { useEffect, useRef, useState } from 'react';
import { getToolName, isDynamicToolUIPart, isToolUIPart, type UIMessage } from 'ai';
import type { LaneMessage } from '@lane/lane-protocol';
import type { Client, Conn } from '../lib/client';
import { useAppStore } from '../lib/store';
import { bootAction, displayModel } from '../lib/sessionBootstrap';
import { blocksFromUIMessages, formsFromUIMessages, stepsFromUIMessages } from '../lib/laneBlocks';
import { useLaneChat, type LaneChatRequest } from './useLaneChat';

const PAGE_SIZE = 200;

export type ApprovalRequest = {
  id: string;
  sessionID: string;
  toolName: string;
  input: unknown;
};

/** 渲染端会话状态：useChat 负责流，REST 负责打开/分页/表单。 */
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
  const [sessionID, setSessionID] = useState<string | null>(null);
  const [olderCursor, setOlderCursor] = useState<string | null>(null);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [bootError, setBootError] = useState<string | null>(null);
  const [agentID, setAgentID] = useState<string | null>(null);
  const selectedModel = useAppStore((state) => state.model);
  const permissionMode = useAppStore((state) => state.permissionMode);
  const setModel = useAppStore((state) => state.setModel);

  const pending = useRef<Pick<LaneChatRequest, 'skills' | 'truncateAfter'>>({});
  async function refreshMessages() {
    if (!sessionID) return;
    const page = await client.session.messages(sessionID, { limit: PAGE_SIZE });
    chat.setMessages(page.data as UIMessage[]);
    setOlderCursor(page.next);
  }

  const chat = useLaneChat({
    baseUrl: conn.baseUrl,
    token: conn.token,
    sessionID: sessionID ?? '',
    onFinish: ({ message, isAbort, isError }) => {
      if (isAbort || isError) return;
      if ((message.metadata as { stoppedByLimit?: boolean })?.stoppedByLimit) {
        void refreshMessages();
      }
    },
    getRequest: () => ({
      ...(selectedModel ? { model: selectedModel } : {}),
      ...(agentID ? { agent: agentID } : {}),
      ...(pending.current.skills ? { skills: pending.current.skills } : {}),
      ...(pending.current.truncateAfter ? { truncateAfter: pending.current.truncateAfter } : {}),
      permissionMode,
    }),
  });

  const messages = chat.messages as LaneMessage[];
  const busy = chat.status === 'submitted' || chat.status === 'streaming';

  async function open(id: string) {
    const page = await client.session.messages(id, { limit: PAGE_SIZE });
    setSessionID(id);
    setOlderCursor(page.next);
    chat.setMessages(page.data as UIMessage[]);
  }

  const store = useAppStore.getState();

  useEffect(() => {
    let cancelled = false;
    setBootError(null);
    async function bootstrap() {
      try {
        const action = bootAction(store.pending);
        if (store.pending) store.setPending(null);
        if (action.kind === 'open') {
          await open(action.sessionID);
          return;
        }
        if (action.kind === 'create') {
          const session = await client.session.create(loc ? { location: loc } : {});
          if (!cancelled) await open(session.id);
          return;
        }
        const page = await client.session.list({
          ...(loc ? { location: loc } : {}),
          limit: 1,
          archived: false,
        });
        if (cancelled) return;
        if (page.data[0]) await open(page.data[0].id);
        else {
          const session = await client.session.create(loc ? { location: loc } : {});
          if (!cancelled) await open(session.id);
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
  }, [client, location]);

  async function selectSession(id: string) {
    if (busy) return;
    await open(id);
  }

  async function newSession() {
    if (busy) return;
    const session = await client.session.create(loc ? { location: loc } : {});
    setSessionID(session.id);
    setOlderCursor(null);
    chat.setMessages([]);
  }

  async function send(text: string, skills: Array<{ id: string; name: string }> = []) {
    const value = text.trim();
    if (!value || !sessionID || busy) return;
    pending.current = { skills: skills.map((skill) => skill.id) };
    await chat.sendMessage({
      text: value,
      metadata: { created: Date.now(), skills },
    });
  }

  async function regenerate(userMessageID: string) {
    if (!sessionID || busy) return;
    const index = messages.findIndex((message) => message.id === userMessageID);
    if (index < 0) return;
    chat.setMessages(messages.slice(0, index + 1));
    pending.current = { truncateAfter: userMessageID };
    await chat.sendMessage();
  }

  async function stop() {
    await chat.stop();
    if (sessionID) await client.session.interrupt(sessionID).catch(() => {});
  }

  async function renameSession(id: string, title: string) {
    await client.session.update(id, { title });
  }

  async function deleteSession(id: string) {
    await client.session.delete(id);
    if (id !== sessionID) return;
    await newSession();
  }

  async function loadOlderMessages() {
    if (!sessionID || !olderCursor || loadingOlder) return;
    setLoadingOlder(true);
    try {
      const page = await client.session.messages(sessionID, {
        limit: PAGE_SIZE,
        cursor: olderCursor,
      });
      chat.setMessages([...(page.data as UIMessage[]), ...chat.messages]);
      setOlderCursor(page.next);
    } finally {
      setLoadingOlder(false);
    }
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
    if (!request) return;
    void chat.addToolApprovalResponse({
      id: request.id,
      approved: decision !== 'reject',
    });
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

  const forms = formsFromUIMessages(messages);
  const status = chat.error || bootError ? 'offline' : sessionID ? 'online' : 'connecting';

  return {
    sessionID,
    workspaceID: location,
    messages,
    blocks: blocksFromUIMessages(messages),
    steps: stepsFromUIMessages(messages),
    forms,
    queue,
    status,
    busy,
    activity: busy ? 'thinking' : 'idle',
    error: chat.error?.message ?? bootError,
    clearError: () => {
      chat.clearError();
      setBootError(null);
    },
    send,
    selectSession,
    newSession,
    renameSession,
    deleteSession,
    stop,
    reply,
    replyForm,
    cancelForm,
    regenerate,
    hasOlderMessages: olderCursor !== null,
    loadingOlderMessages: loadingOlder,
    loadOlderMessages,
    model: displayModel(selectedModel, messages),
    agentID,
    setModel,
    setAgent: setAgentID,
  };
}
