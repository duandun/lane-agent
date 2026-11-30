import { useEffect, useRef, useState } from 'react';
import type { FormAnswer, FormInfo, PermissionRequest, SessionInfo } from '@opencode/client';
import type { Client, Conn } from '../lib/client';
import {
  blocksFromMessages,
  patch,
  stepsFromMessages,
  upsert,
  type Block,
  type SkillTag,
  type StepInfo,
  type ToolStatus,
} from '../lib/blocks';
import { errorText } from '../lib/error';
import { keepOlderBlocks, keepOlderSteps, olderMessageCursor } from '../lib/messagePaging';
import { useAppStore } from '../lib/store';
import { titleOf } from '../lib/title';

export type ChatStatus = 'connecting' | 'online' | 'offline';

/** 服务端 message.list 的 limit 上限。 */
const MESSAGE_PAGE_SIZE = 200;

/** 一轮执行中 agent 正在做什么，用来驱动伙伴动画。 */
export type AgentActivity = 'idle' | 'thinking' | 'talking' | 'reading' | 'working';

export type ModelRef = { providerID: string; id: string };

function textOf(content: unknown): string {
  if (!Array.isArray(content)) return '';
  return content
    .map((item) =>
      item && typeof item === 'object' && 'text' in item ? String((item as any).text) : ''
    )
    .filter(Boolean)
    .join('\n');
}

/**
 * 一个 OpenCode 会话的全部状态与行为：建会话、订阅 SSE 事件流、维护消息
 * block、等待授权，以及发送 / 停止 / 重新生成。
 *
 * UI 只消费返回值；模型选择等展示层状态仍留在 Chat 里。
 */
export function useChatSession(conn: Conn, client: Client) {
  const [sessionID, setSessionID] = useState<string | null>(null);
  const [projectID, setProjectID] = useState<string | null>(null);
  const [loadingMessages, setLoadingMessages] = useState(false);
  const [olderCursor, setOlderCursor] = useState<string | null>(null);
  const [loadingOlderMessages, setLoadingOlderMessages] = useState(false);
  const [agentID, setAgentID] = useState<string | null>(null);
  const [blocks, setBlocks] = useState<Block[]>([]);
  const [steps, setSteps] = useState<Record<string, StepInfo>>({});
  const [revision, setRevision] = useState(0);
  const [status, setStatus] = useState<ChatStatus>('connecting');
  const [busy, setBusy] = useState(false);
  const [activity, setActivity] = useState<AgentActivity>('idle');
  const [queue, setQueue] = useState<PermissionRequest[]>([]);
  const [forms, setForms] = useState<FormInfo[]>([]);
  const [formPending, setFormPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const sessionRef = useRef<string | null>(null);
  // 连续切换会话时，只让最后一次 openSession 收起 loading。
  const openSeq = useRef(0);
  // 已经从更早分页加载过的消息，reload 时用来保留它们的 block / step。
  const olderMessageIDs = useRef(new Set<string>());

  useEffect(() => {
    sessionRef.current = sessionID;
  }, [sessionID]);

  async function reload(id: string) {
    // 服务端 limit 上限 200；取最新的一页再反转为时间顺序，否则长会话只会拿到最早的 200 条。
    const response = await client.message.list({
      sessionID: id,
      order: 'desc',
      limit: MESSAGE_PAGE_SIZE,
    });
    const messages = [...response.data].reverse();
    const latest = blocksFromMessages(messages);
    // 保留之前往上翻出来的更早消息，只重建最近 200 条。
    setBlocks((current) => keepOlderBlocks(current, latest, olderMessageIDs.current));
    setSteps((current) =>
      keepOlderSteps(current, stepsFromMessages(messages), olderMessageIDs.current)
    );
    // 已经翻过更早分页时保持原游标，否则会重复拉同一页。
    if (olderMessageIDs.current.size === 0) {
      setOlderCursor(
        olderMessageCursor(response.data.length, MESSAGE_PAGE_SIZE, response.cursor?.next)
      );
    }
  }

  /** 往前加载一页更早的消息；服务端按游标里的方向翻页。 */
  async function loadOlderMessages() {
    if (!sessionID || !olderCursor || loadingOlderMessages) return;
    const id = sessionID;
    setLoadingOlderMessages(true);
    try {
      const response = await client.message.list({
        sessionID: id,
        limit: MESSAGE_PAGE_SIZE,
        cursor: olderCursor,
      });
      if (sessionRef.current !== id) return;
      const messages = [...response.data].reverse();
      for (const message of messages) olderMessageIDs.current.add(message.id);
      setBlocks((current) => [...blocksFromMessages(messages), ...current]);
      setSteps((current) => ({ ...stepsFromMessages(messages), ...current }));
      setOlderCursor(
        olderMessageCursor(response.data.length, MESSAGE_PAGE_SIZE, response.cursor?.next)
      );
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setLoadingOlderMessages(false);
    }
  }

  function patchStep(messageID: string, update: Partial<StepInfo>) {
    setSteps((current) => ({
      ...current,
      [messageID]: { ...(current[messageID] ?? { messageID }), ...update },
    }));
  }

  // 打开一个已有会话：ID、agent、消息和待回答的表单都从服务端重建。
  async function openSession(id: string, info?: SessionInfo) {
    setSessionID(id);
    setAgentID(info?.agent ?? null);
    setProjectID(info?.projectID ?? null);
    setBlocks([]);
    setSteps({});
    olderMessageIDs.current = new Set();
    setOlderCursor(null);
    setForms([]);
    setError(null);
    const seq = ++openSeq.current;
    setLoadingMessages(true);
    try {
      await reload(id);
    } finally {
      if (seq === openSeq.current) setLoadingMessages(false);
    }
    if (!info || !info.agent) {
      try {
        const detail = await client.session.get({ sessionID: id });
        setAgentID(detail.agent ?? null);
        setProjectID(detail.projectID);
      } catch {
        // 拿不到详情时保留空 agent，服务端会用默认角色。
      }
    }
    try {
      const pending = await client.session.form.list({ sessionID: id });
      if (pending.length) setForms(pending);
    } catch {
      // 老版本服务端没有 form API 时忽略。
    }
  }

  async function createSession() {
    const session = await client.session.create({
      location: conn.directory ? { directory: conn.directory } : undefined,
    });
    await openSession(session.id, session);
    return session;
  }

  // 普通连接打开目录里最近的会话，没有历史时新建；跨工作区切换按 store 里的 pending 打开指定会话或新建。
  useEffect(() => {
    let cancelled = false;

    async function bootstrap() {
      const pending = useAppStore.getState().pending;
      useAppStore.getState().setPending(null);
      try {
        if (pending?.create) {
          await createSession();
        } else if (pending?.sessionID) {
          await openSession(pending.sessionID);
        } else {
          const page = await client.session.list({
            directory: conn.directory || undefined,
            order: 'desc',
            limit: 1,
            // 官方接口约定：parentID=null 只返回根会话；archived=false 排除归档会话。
            parentID: null,
            archived: false,
          });
          if (cancelled) return;
          if (page.data.length) await openSession(page.data[0].id, page.data[0]);
          else await createSession();
        }
        if (cancelled) return;
        setStatus('online');
      } catch (cause) {
        if (cancelled) return;
        setStatus('offline');
        setError(errorText(cause));
      }
    }

    void bootstrap();
    return () => {
      cancelled = true;
    };
  }, [client, conn.directory]);

  // 连接建立前已经产生的授权请求。
  useEffect(() => {
    let cancelled = false;

    async function loadPendingPermissions() {
      try {
        const response = await client.permission.request.list({
          location: conn.directory ? { directory: conn.directory } : undefined,
        });
        if (!cancelled && response.data.length) setQueue(response.data);
      } catch {
        // 实验性接口；服务端不提供时忽略。
      }
    }

    void loadPendingPermissions();
    return () => {
      cancelled = true;
    };
  }, [client, conn.directory]);

  // 驱动整个 UI 的唯一事件流。
  useEffect(() => {
    const controller = new AbortController();

    async function subscribe() {
      try {
        for await (const event of client.event.subscribe({ signal: controller.signal })) {
          switch (event.type) {
            case 'server.connected':
              setStatus('online');
              break;

            case 'session.agent.selected':
              if (event.data.sessionID !== sessionRef.current) break;
              setAgentID(event.data.agent);
              break;

            case 'session.execution.started':
              if (event.data.sessionID !== sessionRef.current) break;
              setBusy(true);
              setActivity('thinking');
              break;

            case 'session.text.started': {
              if (event.data.sessionID !== sessionRef.current) break;
              const id = `text:${event.data.assistantMessageID}:${event.data.ordinal}`;
              setBlocks((current) =>
                upsert(current, {
                  id,
                  kind: 'text',
                  text: '',
                  meta: { at: event.created, messageID: event.data.assistantMessageID },
                })
              );
              setActivity('talking');
              break;
            }

            case 'session.text.delta': {
              if (event.data.sessionID !== sessionRef.current) break;
              const id = `text:${event.data.assistantMessageID}:${event.data.ordinal}`;
              setBlocks((current) => {
                if (!current.some((block) => block.id === id)) {
                  return upsert(current, {
                    id,
                    kind: 'text',
                    text: event.data.delta,
                    meta: { at: event.created, messageID: event.data.assistantMessageID },
                  });
                }
                return patch(current, id, (block) =>
                  block.kind === 'text' ? { ...block, text: block.text + event.data.delta } : block
                );
              });
              setActivity('talking');
              break;
            }

            case 'session.text.ended': {
              if (event.data.sessionID !== sessionRef.current) break;
              const id = `text:${event.data.assistantMessageID}:${event.data.ordinal}`;
              setBlocks((current) => {
                if (!current.some((block) => block.id === id)) {
                  return upsert(current, {
                    id,
                    kind: 'text',
                    text: event.data.text,
                    meta: {
                      at: event.created,
                      end: event.created,
                      messageID: event.data.assistantMessageID,
                    },
                  });
                }
                return patch(current, id, (block) =>
                  block.kind === 'text'
                    ? {
                        ...block,
                        text: event.data.text,
                        meta: { ...block.meta, end: event.created },
                      }
                    : block
                );
              });
              setActivity('thinking');
              break;
            }

            case 'session.reasoning.started': {
              if (event.data.sessionID !== sessionRef.current) break;
              const id = `reasoning:${event.data.assistantMessageID}:${event.data.ordinal}`;
              setBlocks((current) =>
                upsert(current, {
                  id,
                  kind: 'reasoning',
                  text: '',
                  meta: { at: event.created, messageID: event.data.assistantMessageID },
                })
              );
              setActivity('thinking');
              break;
            }

            case 'session.reasoning.delta': {
              if (event.data.sessionID !== sessionRef.current) break;
              const id = `reasoning:${event.data.assistantMessageID}:${event.data.ordinal}`;
              setBlocks((current) => {
                if (!current.some((block) => block.id === id)) {
                  return upsert(current, {
                    id,
                    kind: 'reasoning',
                    text: event.data.delta,
                    meta: { at: event.created, messageID: event.data.assistantMessageID },
                  });
                }
                return patch(current, id, (block) =>
                  block.kind === 'reasoning'
                    ? { ...block, text: block.text + event.data.delta }
                    : block
                );
              });
              break;
            }

            case 'session.reasoning.ended': {
              if (event.data.sessionID !== sessionRef.current) break;
              const id = `reasoning:${event.data.assistantMessageID}:${event.data.ordinal}`;
              setBlocks((current) =>
                patch(current, id, (block) =>
                  block.kind === 'reasoning'
                    ? { ...block, meta: { ...block.meta, end: event.created } }
                    : block
                )
              );
              break;
            }

            case 'session.tool.input.started': {
              if (event.data.sessionID !== sessionRef.current) break;
              setActivity(event.data.name === 'read' ? 'reading' : 'working');
              setBlocks((current) =>
                upsert(current, {
                  id: `tool:${event.data.id}`,
                  kind: 'tool',
                  name: event.data.name,
                  status: 'running',
                  detail: '',
                  meta: { at: event.created, messageID: event.data.assistantMessageID },
                })
              );
              break;
            }

            case 'session.tool.called': {
              if (event.data.sessionID !== sessionRef.current) break;
              setBlocks((current) =>
                patch(current, `tool:${event.data.id}`, (block) =>
                  block.kind === 'tool'
                    ? {
                        ...block,
                        detail: JSON.stringify(event.data.input, null, 2),
                        input: event.data.input,
                      }
                    : block
                )
              );
              break;
            }

            case 'session.tool.success': {
              if (event.data.sessionID !== sessionRef.current) break;
              setBlocks((current) =>
                patch(current, `tool:${event.data.id}`, (block) =>
                  block.kind === 'tool'
                    ? {
                        ...block,
                        status: 'ok' as ToolStatus,
                        detail: textOf(event.data.content) || block.detail,
                        meta: { ...block.meta, end: event.created },
                      }
                    : block
                )
              );
              break;
            }

            case 'session.tool.failed': {
              if (event.data.sessionID !== sessionRef.current) break;
              setBlocks((current) =>
                patch(current, `tool:${event.data.id}`, (block) =>
                  block.kind === 'tool'
                    ? {
                        ...block,
                        status: 'error' as ToolStatus,
                        detail: textOf(event.data.content) || errorText(event.data.error),
                        meta: { ...block.meta, end: event.created },
                      }
                    : block
                )
              );
              break;
            }

            case 'session.step.started': {
              if (event.data.sessionID !== sessionRef.current) break;
              patchStep(event.data.assistantMessageID, {
                agent: event.data.agent,
                model: `${event.data.model.providerID}/${event.data.model.id}`,
                started: event.data.started,
              });
              break;
            }

            case 'session.step.first-token':
              if (event.data.sessionID !== sessionRef.current) break;
              patchStep(event.data.assistantMessageID, { firstToken: event.created });
              break;

            case 'session.step.streamed':
              if (event.data.sessionID !== sessionRef.current) break;
              patchStep(event.data.assistantMessageID, { streamed: event.created });
              break;

            case 'session.step.ended': {
              if (event.data.sessionID !== sessionRef.current) break;
              patchStep(event.data.assistantMessageID, {
                ended: event.created,
                finish: event.data.finish,
                tokens: event.data.tokens,
                cost: event.data.cost,
              });
              break;
            }

            case 'session.step.failed': {
              if (event.data.sessionID !== sessionRef.current) break;
              patchStep(event.data.assistantMessageID, {
                ended: event.created,
                finish: 'error',
                tokens: event.data.tokens,
                cost: event.data.cost,
                error: JSON.stringify(event.data.error),
              });
              break;
            }

            case 'permission.asked':
              setActivity('thinking');
              setQueue((current) =>
                current.some((item) => item.id === event.data.id)
                  ? current
                  : [...current, { ...event.data } as PermissionRequest]
              );
              break;

            case 'permission.replied':
              setQueue((current) => current.filter((item) => item.id !== event.data.requestID));
              break;

            case 'form.created': {
              const form = event.data.form as unknown as FormInfo;
              if (form.sessionID !== sessionRef.current) break;
              setActivity('thinking');
              setForms((current) =>
                current.some((item) => item.id === form.id) ? current : [...current, form]
              );
              break;
            }

            case 'form.replied':
            case 'form.cancelled':
              setForms((current) => current.filter((item) => item.id !== event.data.id));
              break;

            // `session.idle` 只表示会话安静下来，并不稳定代表一轮结束；
            // 真正的结束信号是 execution.*，因此在这几个事件上收尾。
            case 'session.execution.succeeded':
            case 'session.idle': {
              if (event.data.sessionID !== sessionRef.current) break;
              setBusy(false);
              setActivity('idle');
              await reload(event.data.sessionID);
              break;
            }

            case 'session.execution.interrupted': {
              if (event.data.sessionID !== sessionRef.current) break;
              setBusy(false);
              setActivity('idle');
              await reload(event.data.sessionID);
              // 服务端消息不保留中断标记；没有完成时间的 step 视为被中断。
              setSteps((current) =>
                Object.fromEntries(
                  Object.entries(current).map(([id, step]) => [
                    id,
                    step.ended ? step : { ...step, interrupted: true },
                  ])
                )
              );
              break;
            }

            case 'session.execution.failed': {
              if (event.data.sessionID !== sessionRef.current) break;
              setBusy(false);
              setActivity('idle');
              setError(JSON.stringify(event.data.error));
              await reload(event.data.sessionID);
              break;
            }
          }
        }
      } catch (cause) {
        if (!controller.signal.aborted) {
          setStatus('offline');
          setError(errorText(cause));
        }
      }
    }

    void subscribe();
    return () => controller.abort();
  }, [client]);

  async function selectSession(id: string, info?: SessionInfo) {
    if (busy || id === sessionID) return;
    try {
      await openSession(id, info);
      setStatus('online');
    } catch (cause) {
      setError(errorText(cause));
    }
  }

  async function newSession() {
    if (busy) return;
    try {
      await createSession();
      setStatus('online');
    } catch (cause) {
      setError(errorText(cause));
    }
  }

  async function renameSession(id: string, title: string) {
    try {
      await client.session.update({ sessionID: id, title });
    } catch (cause) {
      setError(errorText(cause));
    }
  }

  async function deleteSession(id: string) {
    try {
      await client.session.remove({ sessionID: id });
      if (id !== sessionID) return;
      setQueue([]);
      // 删掉的是当前会话：打开同目录下一条，没有就新建。
      const page = await client.session.list({
        directory: conn.directory || undefined,
        order: 'desc',
        limit: 1,
        parentID: null,
        archived: false,
      });
      if (page.data.length) await openSession(page.data[0].id, page.data[0]);
      else await createSession();
      setStatus('online');
    } catch (cause) {
      setError(errorText(cause));
    }
  }

  async function send(text: string, skills: SkillTag[] = []) {
    const value = text.trim();
    if (!value || !sessionID || busy) return;
    // 第一条提问作为会话标题。
    const first = !blocks.some((block) => block.kind === 'user');
    setBusy(true);
    setActivity('thinking');
    setError(null);
    setBlocks((current) => [
      ...current,
      {
        id: `local:${Date.now()}`,
        kind: 'user',
        text: value,
        skills,
        meta: { at: Date.now() },
      },
    ]);
    try {
      await client.session.prompt({
        sessionID,
        text: value,
        skills: skills.length ? skills.map(({ id }) => ({ id })) : undefined,
      });
      if (first) {
        void client.session.update({ sessionID, title: titleOf(value) }).catch(() => {});
      }
    } catch (cause) {
      setBusy(false);
      setError(errorText(cause));
    }
  }

  // 重新执行产生这条回答的 prompt。revert.stage 会让服务端从该 user 消息
  // 开始截断，因此新一轮会替换旧回答，而不是追加。
  async function regenerate(userMessageID: string, text: string, userBlockID: string) {
    if (!sessionID || busy) return;
    setError(null);
    setBusy(true);
    setActivity('thinking');
    setBlocks((current) => {
      const index = current.findIndex((block) => block.id === userBlockID);
      return index === -1 ? current : current.slice(0, index + 1);
    });
    try {
      await client.session.revert.stage({ sessionID, messageID: userMessageID, files: false });
      // 轨迹快照需要丢弃被截断的旧回答。
      setRevision((value) => value + 1);
      await client.session.prompt({ sessionID, text });
    } catch (cause) {
      setBusy(false);
      setError(errorText(cause));
    }
  }

  async function stop() {
    if (!sessionID) return;
    try {
      await client.session.interrupt({ sessionID });
    } catch (cause) {
      setError(errorText(cause));
    }
  }

  async function reply(decision: 'once' | 'always' | 'reject') {
    const request = queue[0];
    if (!request) return;
    setQueue((current) => current.slice(1));
    try {
      await client.permission.reply({
        sessionID: request.sessionID,
        requestID: request.id,
        decision,
      });
    } catch (cause) {
      setError(errorText(cause));
    }
  }

  async function replyForm(answer: FormAnswer) {
    const form = forms[0];
    if (!form) return;
    setFormPending(true);
    try {
      await client.session.form.reply({
        sessionID: form.sessionID,
        formID: form.id,
        answer,
      });
      setForms((current) => current.slice(1));
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setFormPending(false);
    }
  }

  async function cancelForm() {
    const form = forms[0];
    if (!form) return;
    setFormPending(true);
    try {
      await client.session.form.cancel({
        sessionID: form.sessionID,
        formID: form.id,
        message: '用户取消',
      });
      setForms((current) => current.slice(1));
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setFormPending(false);
    }
  }

  async function switchModel(model: ModelRef) {
    if (!sessionID) return;
    try {
      await client.session.switchModel({ sessionID, model });
    } catch (cause) {
      setError(errorText(cause));
    }
  }

  async function switchAgent(agent: string) {
    if (!sessionID) return;
    try {
      await client.session.switchAgent({ sessionID, agent });
      setAgentID(agent);
    } catch (cause) {
      setError(errorText(cause));
    }
  }

  return {
    sessionID,
    projectID,
    loadingMessages,
    hasOlderMessages: olderCursor !== null,
    loadingOlderMessages,
    loadOlderMessages,
    agentID,
    blocks,
    steps,
    revision,
    status,
    busy,
    activity,
    queue,
    forms,
    formPending,
    error,
    clearError: () => setError(null),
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
    switchModel,
    switchAgent,
  };
}
