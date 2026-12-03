import { useEffect, useRef, useState } from 'react';
import { getToolName, isDynamicToolUIPart, isToolUIPart, type UIMessage } from 'ai';
import { LaneClientError } from '@lane/lane-client';
import type { LaneMessage } from '@lane/lane-protocol';
import type { Client, Conn } from '../lib/client';
import { useAppStore } from '../lib/store';
import { bootAction, displayModel } from '../lib/sessionBootstrap';
import { blocksFromUIMessages, formsFromUIMessages, stepsFromUIMessages } from '../lib/laneBlocks';
import { useLaneChat, type LaneChatRequest } from './useLaneChat';

const PAGE_SIZE = 100;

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
  const busyRef = useRef(busy);
  useEffect(() => {
    busyRef.current = busy;
  }, [busy]);
  const [pendingSteers, setPendingSteers] = useState<Array<{ id: string; text: string }>>([]);
  /** 已经作为 steering-message part 出现在消息里的追问 id。 */
  const seenSteerIds = useRef(new Set<string>());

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

  async function send(
    text: string,
    skills: Array<{ id: string; name: string }> = [],
    files: string[] = []
  ) {
    const value = text.trim();
    if (!value || !sessionID || busy) return;
    pending.current = { skills: skills.map((skill) => skill.id) };
    // 文件清单放在消息的第一个 text part，只给模型看；界面用 metadata.files 渲染标签。
    const parts: UIMessage['parts'] = [];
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
  }

  /**
   * 运行中追问：写入当前 generation 的下一个 step。
   * 409 多数是 /steer 比 /v1/chat 先到，用同一个 id 短暂重试（服务端按 id 幂等）。
   */
  async function steer(text: string): Promise<boolean> {
    const value = text.trim();
    if (!value || !sessionID || !busyRef.current) return false;
    const id = crypto.randomUUID();
    setPendingSteers((current) => [...current, { id, text: value }]);
    for (let attempt = 0; ; attempt++) {
      try {
        await client.session.steer(sessionID, { id, text: value });
        return true;
      } catch (error) {
        const retryable = error instanceof LaneClientError && error.retryable;
        if (!retryable || attempt >= 3 || !busyRef.current) break;
        await new Promise((resolve) => setTimeout(resolve, 150 * (attempt + 1)));
      }
    }
    setPendingSteers((current) => current.filter((item) => item.id !== id));
    return false;
  }

  async function regenerate(userMessageID: string) {
    if (!sessionID || busy) return;
    const index = messages.findIndex((message) => message.id === userMessageID);
    if (index < 0) return;
    chat.setMessages(messages.slice(0, index + 1));
    pending.current = { truncateAfter: userMessageID };
    await chat.sendMessage();
  }

  /** 停止本轮；返回尚未送达的追问文本，由调用方放回输入框。 */
  async function stop(): Promise<string[]> {
    const leftovers = pendingSteers
      .filter((item) => !seenSteerIds.current.has(item.id))
      .map((item) => item.text);
    // 主动停止后不再补发：id 标记为已处理，避免 busy→idle 的兜底逻辑再次发送。
    for (const item of pendingSteers) seenSteerIds.current.add(item.id);
    setPendingSteers([]);
    await chat.stop();
    if (sessionID) await client.session.interrupt(sessionID).catch(() => {});
    return leftovers;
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

  // 送达后从 pending 里移除：steering part 会出现在 assistant 消息中。
  useEffect(() => {
    if (!pendingSteers.length) return;
    const pendingIDs = new Set(pendingSteers.map((item) => item.id));
    for (let i = messages.length - 1; i >= 0 && pendingIDs.size > 0; i--) {
      const message = messages[i];
      if (message.role !== 'assistant') continue;
      for (const part of message.parts) {
        if (part.type === 'steering-message' && pendingIDs.delete(part.id)) {
          seenSteerIds.current.add(part.id);
        }
      }
    }
    if (pendingIDs.size !== pendingSteers.length) {
      setPendingSteers((current) => current.filter((item) => !seenSteerIds.current.has(item.id)));
    }
  }, [messages, pendingSteers]);

  // 本轮结束仍有没送达的追问：合并成一条普通消息补发，避免内容丢失。
  const wasBusy = useRef(false);
  useEffect(() => {
    const previous = wasBusy.current;
    wasBusy.current = busy;
    if (!previous || busy) return;
    // 审批/表单暂停不算本轮结束，补发会打乱挂起的工具调用。
    if (queue.length > 0 || forms.length > 0) return;
    const leftovers = pendingSteers.filter((item) => !seenSteerIds.current.has(item.id));
    if (!leftovers.length) return;
    const ids = new Set(leftovers.map((item) => item.id));
    for (const id of ids) seenSteerIds.current.add(id);
    setPendingSteers((current) => current.filter((item) => !ids.has(item.id)));
    void send(leftovers.map((item) => item.text).join('\n\n'));
  }, [busy, pendingSteers, queue.length, forms.length, send]);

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
    steer,
    pendingSteerTexts: pendingSteers.map((item) => item.text),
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
