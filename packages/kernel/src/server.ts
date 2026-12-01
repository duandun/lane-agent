import { Readable } from 'node:stream';
import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import { createUIMessageStreamResponse } from 'ai';
import type { LanguageModel } from 'ai';
import type { LaneErrorBody, LaneMessage, SessionInfo } from '@lane/lane-protocol';
import { uiMessageSchema } from '@lane/lane-protocol';
import { INTERNAL_FAILURE, runChat, UPSTREAM_FAILURE, type ChatRun } from './agent';
import { requireToken } from './auth';
import {
  appendMessage,
  createSession,
  deleteSession,
  getSession,
  InvalidCursorError,
  listMessages,
  listSessions,
  openDatabase,
  replaceMessages,
  updateSessionTitle,
  type Database,
  type StoredSession,
} from './db';
import { migrateLegacyDatabase } from './migrate';
import { listModels } from './models';

export { issueToken } from './auth';

export type LaneServerOptions = {
  root: string;
  token: string;
  model: LanguageModel;
  databasePath: string;
  /** 旧 opencode.db 路径；提供时启动一次性迁入新库（只读打开，失败只记日志）。 */
  legacyDatabasePath?: string;
};

/** 运行态只放内存里的 abort/running，会话与消息本体都在 SQLite。 */
type Running = {
  running: boolean;
  abort?: AbortController;
};

/** 会话行 → 协议里的 SessionInfo。 */
function toInfo(s: StoredSession): SessionInfo {
  return {
    id: s.id,
    title: s.title,
    createdAt: s.createdAt,
    updatedAt: s.updatedAt,
    location: s.location,
  };
}

/**
 * 创建挂好路由与中间件的 express app；不 listen，由调用方 app.listen(port)。
 * 会话与消息持久化到 databasePath 指向的 SQLite 库，重启后仍在。
 */
export function createLaneServer(opts: LaneServerOptions): Express {
  const app = express();
  const db: Database = openDatabase(opts.databasePath);
  if (opts.legacyDatabasePath) migrateLegacyDatabase(db, opts.legacyDatabasePath);
  const running = new Map<string, Running>();

  const fail = (
    res: Response,
    status: number,
    code: LaneErrorBody['code'],
    message: string,
    retryable = false
  ): void => {
    res.status(status).json({ code, message, retryable } satisfies LaneErrorBody);
  };

  /** 取 id 对应的运行态（懒创建），chat/interrupt/delete 共用。 */
  const runningOf = (id: string): Running => {
    let state = running.get(id);
    if (!state) {
      state = { running: false };
      running.set(id, state);
    }
    return state;
  };

  /** 统一把非法游标归为 400，避免字符串匹配错误文案。 */
  const withCursor = (res: Response, fn: () => { data: unknown[]; next: string | null }): void => {
    try {
      res.json(fn());
    } catch (err) {
      if (err instanceof InvalidCursorError) {
        fail(res, 400, 'invalid-request', '非法的游标');
        return;
      }
      throw err;
    }
  };

  const sessionInfo = (id: string): SessionInfo | undefined => {
    const s = getSession(db, id);
    return s ? toInfo(s) : undefined;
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

  app.get('/v1/sessions', (req, res) => {
    const limit = Number(req.query.limit);
    const cursor = typeof req.query.cursor === 'string' ? req.query.cursor : undefined;
    const archived = req.query.archived === '1' || req.query.archived === 'true';
    withCursor(res, () => {
      const page = listSessions(db, { limit, cursor, archived });
      return { data: page.data.map(toInfo), next: page.next };
    });
  });

  app.post('/v1/sessions', (req, res) => {
    const title = typeof req.body?.title === 'string' && req.body.title ? req.body.title : '新会话';
    const info = toInfo(createSession(db, { location: opts.root, title }));
    res.status(201).json(info);
  });

  app.get('/v1/sessions/:id', (req, res) => {
    const info = sessionInfo(String(req.params.id));
    if (!info) return fail(res, 404, 'not-found', '会话不存在');
    res.json(info);
  });

  app.get('/v1/sessions/:id/messages', (req, res) => {
    const id = String(req.params.id);
    if (!getSession(db, id)) return fail(res, 404, 'not-found', '会话不存在');
    const limit = Number(req.query.limit);
    const cursor = typeof req.query.cursor === 'string' ? req.query.cursor : undefined;
    withCursor(res, () => {
      const page = listMessages(db, id, { limit, cursor });
      // 仓储按 seq 倒序翻页，响应页内翻回时间序；跨页整体仍是最新在前。
      return { data: [...page.data].reverse(), next: page.next };
    });
  });

  // 重命名（设计里的 PATCH/POST 合并成 POST）
  app.post('/v1/sessions/:id', (req, res) => {
    const id = String(req.params.id);
    if (!getSession(db, id)) return fail(res, 404, 'not-found', '会话不存在');
    if (typeof req.body?.title !== 'string') {
      return fail(res, 400, 'invalid-request', 'title 必须是字符串');
    }
    const updated = updateSessionTitle(db, id, req.body.title);
    res.json(toInfo(updated!));
  });

  app.delete('/v1/sessions/:id', (req, res) => {
    const id = String(req.params.id);
    if (!getSession(db, id)) return fail(res, 404, 'not-found', '会话不存在');
    if (runningOf(id).running) return fail(res, 409, 'invalid-request', '会话正在运行', true);
    deleteSession(db, id);
    running.delete(id);
    res.json({ ok: true });
  });

  // 唯一运行入口：body 里是完整 UIMessage 历史（含本轮 user 消息），
  // 审批、文本、工具结果都走 UI message stream，响应体供 useChat 消费。
  app.post('/v1/chat', async (req, res) => {
    const body = req.body ?? {};
    const messages = body.messages;
    if (!Array.isArray(messages) || messages.length === 0) {
      return fail(res, 400, 'invalid-request', '缺少 messages');
    }
    if (messages.length > 500) {
      return fail(res, 400, 'invalid-request', '消息数量超过上限');
    }

    let sessionID: string;
    if (typeof body.sessionID === 'string' && body.sessionID) {
      sessionID = body.sessionID;
      if (!getSession(db, sessionID)) return fail(res, 404, 'not-found', '会话不存在');
    } else {
      sessionID = createSession(db, { location: opts.root, title: '新会话' }).id;
    }
    const state = runningOf(sessionID);
    if (state.running) return fail(res, 409, 'invalid-request', '会话正在运行', true);

    // 信任边界：只做结构校验（part 细节交给 AI SDK），非法直接 400 而不是 500。
    if (!messages.every((m: unknown) => uiMessageSchema.safeParse(m).success)) {
      return fail(res, 400, 'invalid-request', 'messages 形状不合法');
    }

    // 每轮携带完整历史：先整段替换落库，成功后再追加本轮 assistant。
    const clientHistory = messages as LaneMessage[];
    replaceMessages(db, sessionID, clientHistory);

    if (sessionInfo(sessionID)!.title === '新会话') {
      const first = (messages[0] as LaneMessage).parts.find((p) => p.type === 'text') as
        { text?: unknown } | undefined;
      if (typeof first?.text === 'string' && first.text) {
        updateSessionTitle(db, sessionID, first.text.slice(0, 30));
      }
    }

    const abort = new AbortController();
    state.abort = abort;
    state.running = true;

    const finish = (): void => {
      state.running = false;
      state.abort = undefined;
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
      // 同步阶段（转换/建流）失败：中断归内部，其余归上游；不回传原始错误。
      finish();
      const failure = abort.signal.aborted ? INTERNAL_FAILURE : UPSTREAM_FAILURE;
      return fail(res, 500, failure.code, failure.message, failure.retryable);
    }

    // 折叠完成（含失败但未中断时带 metadata.error 的 assistant）后写回，
    // 中断/取消时 msgs 为 undefined，只保留已落库的客户端历史。
    // 续轮（审批补发）时 assistant 合并进既有消息（id 不变），走整段替换；
    // 普通轮次只追加新增的那条 assistant。
    const clientIds = new Set(clientHistory.map((m) => m.id));
    void run.messages
      .then((msgs) => {
        if (msgs && msgs.length > 0) {
          const assistant = msgs[msgs.length - 1];
          if (assistant.role === 'assistant') {
            if (clientIds.has(assistant.id)) replaceMessages(db, sessionID, msgs);
            else appendMessage(db, sessionID, assistant);
          }
        }
      })
      .catch((err: unknown) => {
        // 落库失败不阻塞本轮响应，只记脱敏日志；finally 负责清 running/abort。
        console.error('持久化本轮消息失败:', err instanceof Error ? err.message : String(err));
      })
      .finally(finish);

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
    const id = String(req.params.id);
    if (!getSession(db, id)) return fail(res, 404, 'not-found', '会话不存在');
    runningOf(id).abort?.abort();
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
