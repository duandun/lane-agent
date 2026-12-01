import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import {
  convertToModelMessages,
  createUIMessageStreamResponse,
  Output,
  stepCountIs,
  toUIMessageStream,
  ToolLoopAgent,
} from 'ai';
import type { LanguageModel, TextStreamPart, ToolSet } from 'ai';
import {
  EVENT,
  encodeEvent,
  parseEvent,
  type LaneErrorBody,
  type LaneEvent,
  type LaneMessage,
  type PermissionRequest,
  type SessionInfo,
} from '@lane/lane-protocol';
import { AgentOutput, buildAgentTools, runTurn, type AgentOutputType } from './agent';
import { requireToken } from './auth';
import { listModels } from './models';
import { makeFileTools } from './tools';

export { issueToken } from './auth';

export type LaneServerOptions = {
  root: string;
  token: string;
  model: LanguageModel;
};

type Session = {
  info: SessionInfo;
  messages: LaneMessage[];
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

const errorMessage = (err: unknown): string => {
  if (err instanceof Error) return err.message;
  return String(err);
};

/** 事件增量折叠进 assistant UIMessage；text 无 id，用 index 表维护 event id → parts 下标。 */
function applyEvent(
  folder: { msg: LaneMessage; index: Map<string, number> },
  type: string,
  d: any
): void {
  const parts = folder.msg.parts as any[];
  switch (type) {
    case EVENT.TextStarted: {
      const i = parts.push({ type: 'text', text: '' }) - 1;
      folder.index.set(d.id, i);
      break;
    }
    case EVENT.TextDelta: {
      let i = folder.index.get(d.id);
      if (i === undefined) {
        i = parts.push({ type: 'text', text: '' }) - 1;
        folder.index.set(d.id, i);
      }
      parts[i].text += d.delta;
      break;
    }
    case EVENT.TextEnded: {
      const i = folder.index.get(d.id);
      if (i !== undefined) parts[i].text = d.text;
      break;
    }
    case EVENT.ReasoningStarted: {
      const i = parts.push({ type: 'reasoning', id: d.id, text: '' }) - 1;
      folder.index.set(d.id, i);
      break;
    }
    case EVENT.ReasoningDelta: {
      let i = folder.index.get(d.id);
      if (i === undefined) {
        i = parts.push({ type: 'reasoning', id: d.id, text: '' }) - 1;
        folder.index.set(d.id, i);
      }
      parts[i].text += d.delta;
      break;
    }
    case EVENT.ReasoningEnded: {
      const i = folder.index.get(d.id);
      if (i !== undefined) parts[i].text = d.text;
      break;
    }
    case EVENT.ToolCalled: {
      let i = folder.index.get(d.id);
      if (i === undefined) {
        i =
          parts.push({
            type: `tool-${d.toolName}`,
            toolCallId: d.id,
            input: d.input,
            state: 'input-available',
          }) - 1;
        folder.index.set(d.id, i);
      } else {
        parts[i].input = d.input;
        parts[i].state = 'input-available';
      }
      break;
    }
    case EVENT.ToolSucceeded: {
      let i = folder.index.get(d.id);
      if (i === undefined) {
        i =
          parts.push({
            type: `tool-${d.toolName}`,
            toolCallId: d.id,
            input: undefined,
            output: d.output,
            state: 'output-available',
          }) - 1;
        folder.index.set(d.id, i);
      } else {
        parts[i].output = d.output;
        parts[i].state = 'output-available';
      }
      break;
    }
    case EVENT.ToolFailed: {
      let i = folder.index.get(d.id);
      if (i === undefined) {
        i =
          parts.push({
            type: `tool-${d.toolName}`,
            toolCallId: d.id,
            input: undefined,
            errorText: String(d.error),
            state: 'output-error',
          }) - 1;
        folder.index.set(d.id, i);
      } else {
        parts[i].errorText = String(d.error);
        parts[i].state = 'output-error';
      }
      break;
    }
    case EVENT.TurnFailed:
      // 失败体已由调用方分类并脱敏，绝不带原始错误文本/堆栈。
      folder.msg.metadata = { ...(folder.msg.metadata ?? {}), error: d };
      break;
    default:
      break;
  }
}

/**
 * 供 toUIMessageStream 使用的源流：过滤掉结构化输出下的 JSON text part，在 finish 前
 * 注入 message 的文本 part（单条 text-delta），保证 UI stream 只暴露正文。
 */
function buildUISourceStream(result: {
  stream: ReadableStream<TextStreamPart<ToolSet>>;
  output: PromiseLike<AgentOutputType | undefined>;
}): ReadableStream<TextStreamPart<ToolSet>> {
  const textId = randomUUID();
  return result.stream.pipeThrough(
    new TransformStream<TextStreamPart<ToolSet>, TextStreamPart<ToolSet>>({
      async transform(part, controller) {
        if (part.type === 'text-start' || part.type === 'text-delta' || part.type === 'text-end') {
          return; // JSON 片段，不发
        }
        if (part.type === 'finish') {
          const output = await Promise.resolve(result.output).catch(() => undefined);
          const msg = typeof output?.message === 'string' ? output.message : '';
          if (msg) {
            controller.enqueue({ type: 'text-start', id: textId });
            controller.enqueue({ type: 'text-delta', id: textId, text: msg });
            controller.enqueue({ type: 'text-end', id: textId });
          }
        }
        controller.enqueue(part);
      },
    })
  );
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

  // 服务端统一分配 seq 与 id，保证 SSE 流（含 permission.asked）严格单调；广播前先过协议校验。
  const broadcast = (type: string, data: unknown): void => {
    const event: LaneEvent = { id: randomUUID(), seq: seq++, created: Date.now(), type, data };
    parseEvent(event);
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

  const askPermission = (sessionId: string) => (req: PermissionRequest) =>
    new Promise<Decision>((resolve) => {
      permissions.set(req.id, { resolve, sessionId });
      broadcast(EVENT.PermissionAsked, req);
    });

  const runPrompt = async (
    session: Session,
    assistant: LaneMessage,
    signal: AbortSignal
  ): Promise<void> => {
    let failed = false;
    const folder = { msg: assistant, index: new Map<string, number>() };
    // 中断时先把该会话待审批权限全部拒绝，避免 onPermission 的 Promise 永久挂起导致 finally 不执行。
    signal.addEventListener('abort', () => denyPendingPermissions(session.info.id), { once: true });
    try {
      const history = await convertToModelMessages(session.messages.slice(0, -1));
      const output = await runTurn({
        model: opts.model,
        system: SYSTEM,
        messages: history,
        tools: makeFileTools(opts.root),
        abortSignal: signal,
        baseSeq: 0, // 广播时会重排 seq，这里的值不使用
        onPermission: askPermission(session.info.id),
        onEvent: (event) => {
          const data = event.type === EVENT.TurnFailed ? UPSTREAM_FAILURE : event.data;
          if (event.type === EVENT.TurnFailed) failed = true;
          broadcast(event.type, data);
          applyEvent(folder, event.type, data);
        },
      });
      if (output) assistant.metadata = { ...(assistant.metadata ?? {}), output };
    } catch {
      if (!failed) {
        broadcast(EVENT.TurnFailed, INTERNAL_FAILURE);
        applyEvent(folder, EVENT.TurnFailed, INTERNAL_FAILURE);
      }
    } finally {
      // 兜底：无论以何种方式结束，都不留下挂起的审批。
      denyPendingPermissions(session.info.id);
      session.running = false;
      session.abort = undefined;
      session.info.updatedAt = Date.now();
    }
  };

  app.use('/v1', requireToken(opts.token), express.json({ type: () => true }));

  app.get('/v1/health', (_req, res) => {
    res.json({
      version: '0.1.0',
      capabilities: ['sessions', 'prompt', 'chat', 'permissions', 'events', 'models'],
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
    const user: LaneMessage = {
      id: randomUUID(),
      role: 'user',
      parts: [{ type: 'text', text }],
    };
    const assistant: LaneMessage = {
      id: randomUUID(),
      role: 'assistant',
      parts: [],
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

  // UI message stream：body 里是完整 UIMessage 历史（含本轮 user 消息），
  // 用 ToolLoopAgent 生命周期回调广播 step/tool/turn，响应体走 toUIMessageStreamResponse 供 useChat 消费。
  app.post('/v1/chat', async (req, res) => {
    const body = req.body ?? {};
    const messages = body.messages;
    if (!Array.isArray(messages) || messages.length === 0) {
      return fail(res, 400, 'invalid-request', '缺少 messages');
    }

    let session: Session | undefined;
    if (typeof body.sessionID === 'string' && body.sessionID) {
      session = sessions.get(body.sessionID);
      if (!session) return fail(res, 404, 'not-found', '会话不存在');
    }
    if (!session) {
      const now = Date.now();
      const info: SessionInfo = {
        id: randomUUID(),
        title: '新会话',
        createdAt: now,
        updatedAt: now,
        location: opts.root,
      };
      session = { info, messages: [], running: false };
      sessions.set(info.id, session);
    }
    if (session.running) return fail(res, 409, 'invalid-request', '会话正在运行', true);

    // 信任边界：入会话前做最轻量形状校验，非法直接 400。
    for (const m of messages) {
      const ok =
        m &&
        typeof m === 'object' &&
        typeof (m as any).id === 'string' &&
        ((m as any).role === 'user' ||
          (m as any).role === 'assistant' ||
          (m as any).role === 'system') &&
        Array.isArray((m as any).parts);
      if (!ok) return fail(res, 400, 'invalid-request', 'messages 形状不合法');
    }

    const assistant: LaneMessage = { id: randomUUID(), role: 'assistant', parts: [] };
    session.messages = [...(messages as LaneMessage[]), assistant];
    if (session.info.title === '新会话') {
      const first = (messages[0] as LaneMessage).parts.find((p) => p.type === 'text') as
        { text?: unknown } | undefined;
      if (typeof first?.text === 'string' && first.text) {
        session.info.title = first.text.slice(0, 30);
      }
    }

    const abort = new AbortController();
    session.abort = abort;
    session.running = true;
    const folder = { msg: assistant, index: new Map<string, number>() };

    const handle = (type: string, data: unknown): void => {
      broadcast(type, data);
      applyEvent(folder, type, data);
    };
    const finish = (): void => {
      denyPendingPermissions(session!.info.id);
      session!.running = false;
      session!.abort = undefined;
      session!.info.updatedAt = Date.now();
    };

    abort.signal.addEventListener('abort', () => denyPendingPermissions(session!.info.id), {
      once: true,
    });

    try {
      const history = await convertToModelMessages(messages as LaneMessage[]);
      const agent = new ToolLoopAgent({
        model: opts.model,
        instructions: SYSTEM,
        tools: buildAgentTools(makeFileTools(opts.root), askPermission(session.info.id)),
        stopWhen: stepCountIs(8),
        output: Output.object({ schema: AgentOutput }),
        onError: () => {
          handle(EVENT.TurnFailed, UPSTREAM_FAILURE);
          finish();
        },
        onAbort: () => {
          handle(EVENT.TurnInterrupted, {});
          finish();
        },
      });
      handle(EVENT.TurnStarted, {});
      const result = await agent.stream({
        messages: history,
        abortSignal: abort.signal,
        onStepStart: ({ stepNumber }) => handle(EVENT.StepStarted, { index: stepNumber }),
        onToolExecutionStart: ({ toolCall }) => {
          handle(EVENT.ToolStarted, { id: toolCall.toolCallId, toolName: toolCall.toolName });
          handle(EVENT.ToolCalled, {
            id: toolCall.toolCallId,
            toolName: toolCall.toolName,
            input: toolCall.input,
          });
        },
        onToolExecutionEnd: ({ toolCall, toolOutput }) => {
          if (toolOutput.type === 'tool-result') {
            handle(EVENT.ToolSucceeded, {
              id: toolCall.toolCallId,
              toolName: toolCall.toolName,
              output: toolOutput.output,
            });
          } else {
            handle(EVENT.ToolFailed, {
              id: toolCall.toolCallId,
              toolName: toolCall.toolName,
              error: errorMessage(toolOutput.error),
              retryable: false,
            });
          }
        },
        onStepEnd: ({ stepNumber, usage, finishReason, reasoningText }) => {
          // 文本改为从结构化输出发出（onEnd），这里不再从 step 文本折叠（那是 JSON）。
          if (reasoningText) {
            const id = randomUUID();
            handle(EVENT.ReasoningStarted, { id });
            handle(EVENT.ReasoningEnded, { id, text: reasoningText });
          }
          handle(EVENT.StepEnded, { index: stepNumber, usage, finishReason });
        },
        onEnd: async ({ finishReason, usage }) => {
          const output = await Promise.resolve(result.output).catch(() => undefined);
          const msg = typeof output?.message === 'string' ? output.message : '';
          if (msg) {
            const id = randomUUID();
            handle(EVENT.TextStarted, { id });
            handle(EVENT.TextDelta, { id, delta: msg });
            handle(EVENT.TextEnded, { id, text: msg });
          }
          if (output) assistant.metadata = { ...(assistant.metadata ?? {}), output };
          handle(EVENT.TurnSucceeded, { finishReason, usage });
          finish();
        },
      });

      const response = createUIMessageStreamResponse({
        stream: toUIMessageStream({ stream: buildUISourceStream(result) }),
      });
      for (const [k, v] of response.headers) res.setHeader(k, v);
      res.status(response.status);
      if (response.body) Readable.fromWeb(response.body as any).pipe(res);
      else res.end();
      // 客户端中途断开（未正常收完）时中止本轮，避免会话卡在 running 状态。
      res.on('close', () => {
        if (!res.writableEnded) abort.abort();
      });
    } catch (err) {
      // 同步阶段（转换/建流）失败：中断 vs 上游分类，不留挂起审批。
      if (abort.signal.aborted) handle(EVENT.TurnInterrupted, {});
      else handle(EVENT.TurnFailed, UPSTREAM_FAILURE);
      finish();
      fail(
        res,
        500,
        abort.signal.aborted ? 'internal' : 'upstream',
        '运行失败',
        !abort.signal.aborted
      );
    }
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
