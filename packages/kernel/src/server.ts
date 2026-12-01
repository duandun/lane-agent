import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import { createUIMessageStreamResponse } from 'ai';
import type { LanguageModel } from 'ai';
import type { LaneErrorBody, LaneMessage, SessionInfo } from '@lane/lane-protocol';
import { runChat, type ChatRun } from './agent';
import { requireToken } from './auth';
import { listModels } from './models';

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

/**
 * 创建挂好路由与中间件的 express app；不 listen，由调用方 app.listen(port)。
 * M1 无持久化：会话、消息都在闭包里。
 */
export function createLaneServer(opts: LaneServerOptions): Express {
  const app = express();
  const sessions = new Map<string, Session>();

  const fail = (
    res: Response,
    status: number,
    code: LaneErrorBody['code'],
    message: string,
    retryable = false
  ): void => {
    res.status(status).json({ code, message, retryable } satisfies LaneErrorBody);
  };

  const sessionOf = (req: Request, res: Response): Session | undefined => {
    const session = sessions.get(String(req.params.id));
    if (!session) fail(res, 404, 'not-found', '会话不存在');
    return session;
  };

  app.use('/v1', requireToken(opts.token), express.json({ type: () => true }));

  app.get('/v1/health', (_req, res) => {
    res.json({
      version: '0.1.0',
      capabilities: ['sessions', 'chat', 'models'],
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

  // 唯一运行入口：body 里是完整 UIMessage 历史（含本轮 user 消息），
  // 审批、文本、工具结果都走 UI message stream，响应体供 useChat 消费。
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

    session.messages = [...(messages as LaneMessage[])];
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

    const finish = (): void => {
      session!.running = false;
      session!.abort = undefined;
      session!.info.updatedAt = Date.now();
    };

    let run: ChatRun;
    try {
      run = await runChat({
        model: opts.model,
        root: opts.root,
        messages: messages as LaneMessage[],
        abortSignal: abort.signal,
      });
    } catch {
      // 同步阶段（转换/建流）失败：中断 vs 上游分类，不回传原始错误。
      finish();
      return fail(
        res,
        500,
        abort.signal.aborted ? 'internal' : 'upstream',
        '运行失败',
        !abort.signal.aborted
      );
    }

    // 折叠完成后写回完整消息列表（历史 + 本轮 assistant），并释放会话。
    void run.messages.then((msgs) => {
      if (msgs) session!.messages = msgs;
      finish();
    });

    const response = createUIMessageStreamResponse({ stream: run.stream });
    for (const [k, v] of response.headers) res.setHeader(k, v);
    res.status(response.status);
    if (response.body) Readable.fromWeb(response.body as any).pipe(res);
    else res.end();
    // 客户端中途断开（未正常收完）时中止本轮，避免会话卡在 running 状态。
    res.on('close', () => {
      if (!res.writableEnded) abort.abort();
    });
  });

  app.post('/v1/sessions/:id/interrupt', (req, res) => {
    const session = sessionOf(req, res);
    if (!session) return;
    session.abort?.abort();
    res.json({ ok: true });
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
