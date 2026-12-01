import { randomUUID } from 'node:crypto';
import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import type { LanguageModel, ModelMessage } from 'ai';
import {
  EVENT,
  encodeEvent,
  type LaneAssistantMessage,
  type LaneErrorBody,
  type LaneEvent,
  type LaneReasoningPart,
  type LaneTextPart,
  type LaneToolPart,
  type LaneUserMessage,
  type SessionInfo,
} from '@lane/lane-protocol';
import { runTurn } from './agent';
import { requireToken } from './auth';
import { listModels } from './models';
import { makeFileTools } from './tools';

export { issueToken } from './auth';

export type LaneServerOptions = {
  root: string;
  token: string;
  model: LanguageModel;
};

// 过渡：任务 2 改存 UIMessage 后，这里直接换成 LaneMessage。
type StoredMessage = LaneUserMessage | LaneAssistantMessage;

type Session = {
  info: SessionInfo;
  messages: StoredMessage[];
  abort?: AbortController;
  running: boolean;
};

type Decision = 'allow' | 'deny';

const SYSTEM = '你是 Lane，运行在用户本地工作区的编程助手。用中文回答，修改文件前先读取相关代码。';

// runTurn 的 turn.failed 只来自模型/流错误 → upstream；其余未预期异常 → internal。
// 两个通道都只回传这份脱敏体，绝不带原始错误文本或堆栈。
const UPSTREAM_FAILURE: LaneErrorBody = {
  code: 'upstream',
  message: '模型调用失败',
  retryable: true,
};
const INTERNAL_FAILURE: LaneErrorBody = {
  code: 'internal',
  message: '运行失败',
  retryable: false,
};

// shortcut: M1 不携带工具历史，下一轮看不到上一轮的工具结果；持久化（M2）时再补全。
function toModelMessages(messages: StoredMessage[]): ModelMessage[] {
  const out: ModelMessage[] = [];
  for (const m of messages) {
    if (m.type === 'user') {
      out.push({ role: 'user', content: m.text });
      continue;
    }
    const text = m.parts
      .filter((p): p is LaneTextPart => p.type === 'text')
      .map((p) => p.text)
      .join('');
    if (text) out.push({ role: 'assistant', content: text });
  }
  return out;
}

const findPart = <T extends LaneTextPart | LaneReasoningPart | LaneToolPart>(
  msg: LaneAssistantMessage,
  type: T['type'],
  id: string
): T | undefined => msg.parts.find((p) => p.type === type && p.id === id) as T | undefined;

function ensureText(msg: LaneAssistantMessage, id: string): LaneTextPart {
  let part = findPart<LaneTextPart>(msg, 'text', id);
  if (!part) {
    part = { type: 'text', id, text: '', time: { created: Date.now() } };
    msg.parts.push(part);
  }
  return part;
}

function ensureReasoning(msg: LaneAssistantMessage, id: string): LaneReasoningPart {
  let part = findPart<LaneReasoningPart>(msg, 'reasoning', id);
  if (!part) {
    part = { type: 'reasoning', id, text: '', time: { created: Date.now() } };
    msg.parts.push(part);
  }
  return part;
}

function ensureTool(msg: LaneAssistantMessage, id: string): LaneToolPart {
  let part = findPart<LaneToolPart>(msg, 'tool', id);
  if (!part) {
    part = {
      type: 'tool',
      id,
      toolName: '',
      input: undefined,
      state: 'running',
      time: { created: Date.now() },
    };
    msg.parts.push(part);
  }
  return part;
}

/** 把 runTurn 的事件增量折叠进 assistant 消息，GET messages 时可直接重建。 */
function applyEvent(msg: LaneAssistantMessage, type: string, d: any): void {
  switch (type) {
    case EVENT.TextStarted:
      ensureText(msg, d.id);
      break;
    case EVENT.TextDelta:
      ensureText(msg, d.id).text += d.delta;
      break;
    case EVENT.TextEnded: {
      const part = ensureText(msg, d.id);
      part.text = d.text;
      part.time.ended = Date.now();
      break;
    }
    case EVENT.ReasoningStarted:
      ensureReasoning(msg, d.id);
      break;
    case EVENT.ReasoningDelta:
      ensureReasoning(msg, d.id).text += d.delta;
      break;
    case EVENT.ReasoningEnded: {
      const part = ensureReasoning(msg, d.id);
      part.text = d.text;
      part.time.ended = Date.now();
      break;
    }
    case EVENT.ToolCalled: {
      const part = ensureTool(msg, d.id);
      part.toolName = d.toolName;
      part.input = d.input;
      break;
    }
    case EVENT.ToolSucceeded: {
      const part = ensureTool(msg, d.id);
      part.toolName = d.toolName;
      part.state = 'succeeded';
      part.output = d.output;
      part.time.ended = Date.now();
      break;
    }
    case EVENT.ToolFailed: {
      const part = ensureTool(msg, d.id);
      part.toolName = d.toolName;
      part.state = 'failed';
      part.error = String(d.error);
      part.time.ended = Date.now();
      break;
    }
    case EVENT.TurnFailed:
      // 失败体已由调用方分类并脱敏，绝不带原始错误文本/堆栈。
      msg.error = d as LaneErrorBody;
      break;
    default:
      break;
  }
}

/**
 * 创建挂好路由与中间件的 express app；不 listen，由调用方 app.listen(port)。
 * M1 无持久化：会话、消息、权限都在闭包里。
 */
export function createLaneServer(opts: LaneServerOptions): Express {
  const app = express();
  const sessions = new Map<string, Session>();
  const permissions = new Map<
    string,
    { resolve: (decision: Decision) => void; sessionId: string }
  >();
  const clients = new Set<Response>();
  const log: LaneEvent[] = [];
  let seq = 0;

  const fail = (
    res: Response,
    status: number,
    code: LaneErrorBody['code'],
    message: string,
    retryable = false
  ): void => {
    res.status(status).json({ code, message, retryable } satisfies LaneErrorBody);
  };

  // 服务端统一分配 seq 与 id，保证 SSE 流（含 permission.asked）严格单调。
  const broadcast = (type: string, data: unknown): void => {
    const event: LaneEvent = { id: randomUUID(), seq: seq++, created: Date.now(), type, data };
    log.push(event);
    for (const client of clients) {
      try {
        client.write(encodeEvent(event));
      } catch {
        clients.delete(client);
      }
    }
  };

  const sessionOf = (req: Request, res: Response): Session | undefined => {
    const session = sessions.get(String(req.params.id));
    if (!session) fail(res, 404, 'not-found', '会话不存在');
    return session;
  };

  // 拒绝某会话所有待审批权限：中断或异常收尾时调用，避免审批 Promise 永久挂起。
  const denyPendingPermissions = (sessionId: string): void => {
    for (const [id, p] of permissions) {
      if (p.sessionId === sessionId) {
        permissions.delete(id);
        p.resolve('deny');
      }
    }
  };

  const runPrompt = async (
    session: Session,
    assistant: LaneAssistantMessage,
    signal: AbortSignal
  ): Promise<void> => {
    let failed = false;
    // 中断时先把该会话待审批权限全部拒绝，避免 onPermission 的 Promise 永久挂起导致 finally 不执行。
    signal.addEventListener('abort', () => denyPendingPermissions(session.info.id), { once: true });
    try {
      const events = runTurn({
        model: opts.model,
        system: SYSTEM,
        // 最后一条是本轮 assistant 占位消息，不属于历史。
        messages: toModelMessages(session.messages.slice(0, -1)),
        tools: makeFileTools(opts.root),
        abortSignal: signal,
        baseSeq: 0, // 广播时会重排 seq，这里的值不使用
        onPermission: (req) =>
          new Promise<Decision>((resolve) => {
            permissions.set(req.id, { resolve, sessionId: session.info.id });
            broadcast(EVENT.PermissionAsked, req);
          }),
      });
      for await (const event of events) {
        const data = event.type === EVENT.TurnFailed ? UPSTREAM_FAILURE : event.data;
        if (event.type === EVENT.TurnFailed) failed = true;
        broadcast(event.type, data);
        applyEvent(assistant, event.type, data);
      }
    } catch {
      if (!failed) {
        broadcast(EVENT.TurnFailed, INTERNAL_FAILURE);
        applyEvent(assistant, EVENT.TurnFailed, INTERNAL_FAILURE);
      }
    } finally {
      // 兜底：无论以何种方式结束，都不留下挂起的审批。
      denyPendingPermissions(session.info.id);
      assistant.time.completed = Date.now();
      session.running = false;
      session.abort = undefined;
      session.info.updatedAt = Date.now();
    }
  };

  app.use('/v1', requireToken(opts.token), express.json({ type: () => true }));

  app.get('/v1/health', (_req, res) => {
    res.json({
      version: '0.1.0',
      capabilities: ['sessions', 'prompt', 'permissions', 'events', 'models'],
    });
  });

  app.get('/v1/models', (_req, res) => {
    res.json({ data: listModels() });
  });

  app.get('/v1/sessions', (_req, res) => {
    res.json({ data: [...sessions.values()].map((s) => s.info) });
  });

  app.post('/v1/sessions', (req, res) => {
    const now = Date.now();
    const id = randomUUID();
    const title = typeof req.body?.title === 'string' && req.body.title ? req.body.title : '新会话';
    const info: SessionInfo = { id, title, createdAt: now, updatedAt: now, location: opts.root };
    sessions.set(id, { info, messages: [], running: false });
    res.status(201).json(info);
  });

  app.get('/v1/sessions/:id', (req, res) => {
    const session = sessionOf(req, res);
    if (session) res.json(session.info);
  });

  app.get('/v1/sessions/:id/messages', (req, res) => {
    const session = sessionOf(req, res);
    if (session) res.json({ data: session.messages });
  });

  // 重命名（设计里的 PATCH/POST 合并成 POST）
  app.post('/v1/sessions/:id', (req, res) => {
    const session = sessionOf(req, res);
    if (!session) return;
    if (typeof req.body?.title !== 'string') {
      return fail(res, 400, 'invalid-request', 'title 必须是字符串');
    }
    session.info.title = req.body.title;
    session.info.updatedAt = Date.now();
    res.json(session.info);
  });

  app.post('/v1/sessions/:id/prompt', (req, res) => {
    const session = sessionOf(req, res);
    if (!session) return;
    const text = req.body?.text;
    if (typeof text !== 'string' || !text.trim()) {
      return fail(res, 400, 'invalid-request', '缺少 prompt 文本');
    }
    if (session.running) {
      return fail(res, 409, 'invalid-request', '会话正在运行', true);
    }

    const now = Date.now();
    const user: LaneUserMessage = {
      id: randomUUID(),
      sessionID: session.info.id,
      type: 'user',
      text,
      time: { created: now },
    };
    const assistant: LaneAssistantMessage = {
      id: randomUUID(),
      sessionID: session.info.id,
      type: 'assistant',
      parts: [],
      time: { created: now },
    };
    session.messages.push(user, assistant);
    if (session.info.title === '新会话') session.info.title = text.slice(0, 30);
    session.info.updatedAt = now;

    const abort = new AbortController();
    session.abort = abort;
    session.running = true;
    res.json({ ok: true });
    void runPrompt(session, assistant, abort.signal);
  });

  app.post('/v1/sessions/:id/interrupt', (req, res) => {
    const session = sessionOf(req, res);
    if (!session) return;
    session.abort?.abort();
    res.json({ ok: true });
  });

  app.post('/v1/permissions/:id', (req, res) => {
    const entry = permissions.get(String(req.params.id));
    if (!entry) return fail(res, 404, 'not-found', '审批请求不存在或已处理');
    const decision = req.body?.decision;
    if (decision !== 'allow' && decision !== 'deny') {
      return fail(res, 400, 'invalid-request', 'decision 必须是 allow 或 deny');
    }
    permissions.delete(String(req.params.id));
    entry.resolve(decision);
    res.json({ ok: true });
  });

  app.get('/v1/events', (req, res) => {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
    });
    res.flushHeaders();
    const lastId = req.headers['last-event-id'];
    if (typeof lastId === 'string') {
      const index = log.findIndex((e) => e.id === lastId);
      if (index !== -1) for (const event of log.slice(index + 1)) res.write(encodeEvent(event));
    }
    clients.add(res);
    res.on('error', () => clients.delete(res));
    req.on('close', () => clients.delete(res));
  });

  app.use('/v1', (_req, res) => fail(res, 404, 'not-found', '接口不存在'));

  // 不向客户端泄露堆栈；JSON 解析失败单独归为 invalid-request。
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if ((err as { type?: string })?.type === 'entity.parse.failed') {
      fail(res, 400, 'invalid-request', '请求体不是合法 JSON');
      return;
    }
    fail(res, 500, 'internal', '服务器内部错误');
  });

  return app;
}
