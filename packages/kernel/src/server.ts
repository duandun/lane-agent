import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { Readable } from 'node:stream';
import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import { createUIMessageStreamResponse, generateText, safeValidateUIMessages } from 'ai';
import type { LanguageModel } from 'ai';
import type { LaneErrorBody, LaneFormAnswer, LaneMessage, SessionInfo } from '@lane/lane-protocol';
import { LaneFormAnswerSchema } from '@lane/lane-protocol';
import { INTERNAL_FAILURE, outputBudget, runChat, UPSTREAM_FAILURE, type ChatRun } from './agent';
import { listAgents, resolveAgent } from './agents';
import { requireToken } from './auth';
import { loadLaneConfig, readInstructions } from './config';
import {
  createSession,
  deleteSession,
  getSession,
  InvalidCursorError,
  listAllMessages,
  listMessages,
  listSessions,
  mergeMessages,
  MessageNotFoundError,
  openDatabase,
  replaceMessages,
  updateSessionTitle,
  type Database,
  type StoredSession,
} from './db';
import { compactHistory, estimateTokens, isContextOverflow, shouldCompact } from './compaction';
import type { AskForm } from './forms';
import { LocationError, resolveLocation } from './locations';
import {
  catalog,
  createLanguageModel,
  defaultModelRef,
  selectModel,
  type ModelFactory,
} from './models';
import { listSkills, resolveSkills, SkillNotFoundError } from './skills';
import { resolveWithin } from './tools';

export { issueToken } from './auth';

export type Summarizer = (input: {
  model: LanguageModel;
  prompt: string;
  signal?: AbortSignal;
}) => Promise<string>;

export type LaneServerOptions = {
  token: string;
  databasePath: string;
  configPath: string;
  defaultLocation: string;
  cors?: string[];
  modelFactory?: ModelFactory;
  summarize?: Summarizer;
  /** 只给测试注入；默认 ~/.agents/skills。 */
  skillsRoot?: string;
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
  const skillsRoot = opts.skillsRoot ?? join(homedir(), '.agents', 'skills');
  const running = new Map<string, Running>();
  /** 挂起的表单：toolCallId → 等待中的 Promise。 */
  const forms = new Map<string, { sessionID: string; resolve: (answer: LaneFormAnswer) => void }>();
  const settledForms = new Map<string, string>();

  const cancelSessionForms = (sessionID: string): void => {
    for (const [id, form] of forms) {
      if (form.sessionID !== sessionID) continue;
      form.resolve({ formID: id, cancel: true });
    }
  };

  const askForm: AskForm = (form, { formID, signal }) =>
    new Promise((resolve) => {
      const settle = (answer: LaneFormAnswer): void => {
        forms.delete(formID);
        if (!answer.cancel) settledForms.set(formID, form.sessionID);
        signal?.removeEventListener('abort', onAbort);
        resolve(answer);
      };
      const onAbort = (): void => settle({ formID, cancel: true });
      forms.set(formID, { sessionID: form.sessionID, resolve: settle });
      signal?.addEventListener('abort', onAbort, { once: true });
    });

  const fail = (
    res: Response,
    status: number,
    code: LaneErrorBody['code'],
    message: string,
    retryable = false
  ): void => {
    res.status(status).json({ code, message, retryable } satisfies LaneErrorBody);
  };

  /** 解析请求里的 location；缺省用 defaultLocation。 */
  const locationOf = (value: unknown): Promise<string> =>
    resolveLocation(typeof value === 'string' && value ? value : opts.defaultLocation);

  /** 把 location/cursor 错误统一映射成 400，其它异常交给错误中间件。 */
  const route =
    (
      fn: (req: Request, res: Response) => Promise<void> | void
    ): ((req: Request, res: Response) => Promise<void>) =>
    async (req, res) => {
      try {
        await fn(req, res);
      } catch (err) {
        if (err instanceof LocationError) return fail(res, 400, 'workspace', err.message);
        if (err instanceof InvalidCursorError) {
          return fail(res, 400, 'invalid-request', '非法的游标');
        }
        throw err;
      }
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

  const sessionInfo = (id: string): SessionInfo | undefined => {
    const s = getSession(db, id);
    return s ? toInfo(s) : undefined;
  };

  const configOf = (location: string) =>
    loadLaneConfig({ globalPath: opts.configPath, location }).config;

  const cors = new Set(opts.cors ?? ['http://localhost:5173']);
  app.use((req, res, next) => {
    const origin = req.headers.origin;
    if (origin && cors.has(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Headers', 'authorization, content-type');
      res.setHeader('Access-Control-Allow-Methods', 'GET,POST,DELETE,OPTIONS');
      res.setHeader('Access-Control-Max-Age', '86400');
    }
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  });

  app.use('/v1', requireToken(opts.token), express.json({ type: () => true, limit: '40mb' }));

  app.get('/v1/health', (_req, res) => {
    res.json({
      version: '0.1.0',
      capabilities: ['sessions', 'chat', 'models', 'agents', 'skills', 'files', 'forms'],
    });
  });

  app.get(
    '/v1/models',
    route(async (req, res) => {
      const location = await locationOf(req.query.location);
      res.json({ data: catalog(configOf(location)).map((entry) => entry.info) });
    })
  );

  app.get(
    '/v1/agents',
    route(async (req, res) => {
      const location = await locationOf(req.query.location);
      res.json({ data: listAgents(configOf(location)) });
    })
  );

  app.get(
    '/v1/skills',
    route(async (req, res) => {
      await locationOf(req.query.location);
      res.json({ data: listSkills(skillsRoot).map((entry) => entry.info) });
    })
  );

  app.get(
    '/v1/locations/resolve',
    route(async (req, res) => {
      const path = typeof req.query.path === 'string' ? req.query.path : '';
      const location = await resolveLocation(path);
      res.json({ location });
    })
  );

  app.get(
    '/v1/files',
    route(async (req, res) => {
      const location = await locationOf(req.query.location);
      const path = typeof req.query.path === 'string' ? req.query.path : '';
      if (!path) return fail(res, 400, 'invalid-request', '缺少 path');
      let target: string;
      try {
        target = await resolveWithin(location, path);
      } catch {
        return fail(res, 400, 'invalid-request', '路径越界');
      }
      let content: string;
      try {
        content = await readFile(target, 'utf8');
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
          return fail(res, 404, 'not-found', '文件不存在');
        }
        throw error;
      }
      if (Buffer.byteLength(content, 'utf8') > 1024 * 1024) {
        return fail(res, 400, 'invalid-request', '文件超过 1MB');
      }
      res.json({ content });
    })
  );

  app.post(
    '/v1/files',
    route(async (req, res) => {
      const location = await locationOf(req.query.location);
      const path = typeof req.query.path === 'string' ? req.query.path : '';
      const content = req.body?.content;
      if (!path || typeof content !== 'string') {
        return fail(res, 400, 'invalid-request', '缺少 path 或 content');
      }
      if (Buffer.byteLength(content, 'utf8') > 1024 * 1024) {
        return fail(res, 400, 'invalid-request', '文件超过 1MB');
      }
      let target: string;
      try {
        target = await resolveWithin(location, path);
      } catch {
        return fail(res, 400, 'invalid-request', '路径越界');
      }
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, content, 'utf8');
      res.json({ ok: true });
    })
  );

  app.post(
    '/v1/generate',
    route(async (req, res) => {
      const location = await locationOf(req.query.location);
      const config = configOf(location);
      const prompt = req.body?.prompt;
      if (typeof prompt !== 'string' || !prompt) {
        return fail(res, 400, 'invalid-request', '缺少 prompt');
      }
      if (Buffer.byteLength(prompt, 'utf8') > 64 * 1024) {
        return fail(res, 400, 'invalid-request', 'prompt 超过 64KB');
      }
      const agentID =
        typeof req.body?.agent === 'string' && req.body.agent ? req.body.agent : undefined;
      const agent = resolveAgent(config, agentID);
      if (agentID && !agent) return fail(res, 400, 'invalid-request', '角色不存在');
      const entries = catalog(config);
      const ref =
        (req.body?.model as { providerID: string; id: string } | undefined) ??
        agent?.model ??
        defaultModelRef(config, agent);
      const entry = selectModel(entries, ref);
      if (!entry) {
        return ref
          ? fail(res, 400, 'invalid-request', '模型不存在')
          : fail(res, 500, 'internal', '没有可用模型');
      }
      const model = (opts.modelFactory ?? createLanguageModel)(entry);
      const system = [req.body?.system, agent?.system]
        .filter((value): value is string => typeof value === 'string' && value.length > 0)
        .join('\n\n');
      const result = await generateText({
        model,
        prompt,
        ...(system ? { system } : {}),
        maxOutputTokens: outputBudget(entry.info.limit),
        abortSignal: AbortSignal.timeout(60_000),
      });
      res.json({ text: result.text });
    })
  );

  app.get(
    '/v1/sessions',
    route(async (req, res) => {
      const limit = Number(req.query.limit);
      const cursor = typeof req.query.cursor === 'string' ? req.query.cursor : undefined;
      const archived = req.query.archived === '1' || req.query.archived === 'true';
      const location =
        typeof req.query.location === 'string' && req.query.location
          ? await resolveLocation(req.query.location)
          : undefined;
      const page = listSessions(db, { limit, cursor, archived, location });
      res.json({ data: page.data.map(toInfo), next: page.next });
    })
  );

  app.post(
    '/v1/sessions',
    route(async (req, res) => {
      const location = await locationOf(req.body?.location);
      const title =
        typeof req.body?.title === 'string' && req.body.title ? req.body.title : '新会话';
      const info = toInfo(createSession(db, { location, title }));
      res.status(201).json(info);
    })
  );

  app.get('/v1/sessions/:id', (req, res) => {
    const info = sessionInfo(String(req.params.id));
    if (!info) return fail(res, 404, 'not-found', '会话不存在');
    res.json(info);
  });

  app.get(
    '/v1/sessions/:id/messages',
    route(async (req, res) => {
      const id = String(req.params.id);
      if (!getSession(db, id)) return fail(res, 404, 'not-found', '会话不存在');
      const limit = Number(req.query.limit);
      const cursor = typeof req.query.cursor === 'string' ? req.query.cursor : undefined;
      const page = listMessages(db, id, { limit, cursor });
      // 仓储按 seq 倒序翻页，响应页内翻回时间序；跨页整体仍是最新在前。
      res.json({ data: [...page.data].reverse(), next: page.next });
    })
  );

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
    cancelSessionForms(id);
    deleteSession(db, id);
    running.delete(id);
    res.json({ ok: true });
  });

  // 唯一运行入口：body 里是完整 UIMessage 历史（含本轮 user 消息），
  // 审批、文本、工具结果都走 UI message stream，响应体供 useChat 消费。
  app.post(
    '/v1/chat',
    route(async (req, res) => {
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
        const location = await locationOf(body.location);
        sessionID = createSession(db, { location, title: '新会话' }).id;
      }
      const state = runningOf(sessionID);
      if (state.running) return fail(res, 409, 'invalid-request', '会话正在运行', true);

      // 信任边界交给 AI SDK：非法消息直接 400，而不是 500。
      const validated = await safeValidateUIMessages<LaneMessage>({ messages });
      if (!validated.success) {
        return fail(res, 400, 'invalid-request', 'messages 形状不合法');
      }

      const session = getSession(db, sessionID)!;
      const location = await resolveLocation(session.location);
      const loaded = loadLaneConfig({ globalPath: opts.configPath, location });
      const config = loaded.config;
      const agentID = typeof body.agent === 'string' && body.agent ? body.agent : undefined;
      const permissionMode =
        body.permissionMode === 'workspace' || body.permissionMode === 'full'
          ? body.permissionMode
          : body.permissionMode === 'read-only' || body.permissionMode === undefined
            ? 'read-only'
            : undefined;
      if (!permissionMode) return fail(res, 400, 'invalid-request', 'permissionMode 不合法');
      const agent = resolveAgent(config, agentID);
      if (agentID && !agent) {
        return fail(res, 400, 'invalid-request', '角色不存在');
      }
      const entries = catalog(config);
      const ref =
        (body.model as { providerID: string; id: string } | undefined) ??
        agent?.model ??
        defaultModelRef(config, agent);
      const entry = selectModel(entries, ref);
      if (!entry) {
        return ref
          ? fail(res, 400, 'invalid-request', '模型不存在')
          : fail(res, 500, 'internal', '没有可用模型');
      }
      const model = (opts.modelFactory ?? createLanguageModel)(entry);

      const skillIDs = Array.isArray(body.skills)
        ? body.skills.filter((id: unknown): id is string => typeof id === 'string')
        : [];
      let skills: Array<{ id: string; name: string; text: string }>;
      try {
        skills = await resolveSkills(skillIDs, skillsRoot);
      } catch (error) {
        if (error instanceof SkillNotFoundError) {
          return fail(res, 400, 'invalid-request', error.message);
        }
        throw error;
      }

      try {
        mergeMessages(db, sessionID, validated.data, {
          ...(typeof body.truncateAfter === 'string' && body.truncateAfter
            ? { truncateAfter: body.truncateAfter }
            : {}),
        });
      } catch (error) {
        if (error instanceof MessageNotFoundError) {
          return fail(res, 400, 'invalid-request', 'truncateAfter 指向的消息不存在');
        }
        throw error;
      }

      const history = listAllMessages(db, sessionID);
      if (sessionInfo(sessionID)!.title === '新会话') {
        const first = history.find((message) => message.role === 'user');
        const text = first?.parts.find((p) => p.type === 'text') as { text?: unknown } | undefined;
        if (typeof text?.text === 'string' && text.text) {
          updateSessionTitle(db, sessionID, text.text.slice(0, 30));
        }
      }
      const identity = await readInstructions(loaded.instructionPaths);
      const instructions = [
        ...identity,
        ...(agent?.system ? [agent.system] : []),
        ...skills.map((skill) => `## 技能：${skill.name}\n${skill.text}`),
      ];
      const context = [
        'system',
        ...identity.map((_text, index) => `identity:${index + 1}`),
        ...(agentID ? [`agent:${agentID}`] : []),
        ...(entry.info.reasoningEffort ? [`reasoning:${entry.info.reasoningEffort}`] : []),
        ...skills.map((skill) => `skill:${skill.id}`),
      ];

      const abort = new AbortController();
      state.abort = abort;
      state.running = true;

      const finish = (): void => {
        state.running = false;
        state.abort = undefined;
      };

      const summarize =
        opts.summarize ??
        (async ({ model: languageModel, prompt, signal }) =>
          (
            await generateText({
              model: languageModel,
              prompt,
              maxOutputTokens: outputBudget(entry.info.limit),
              abortSignal: signal,
            })
          ).text);
      const compact = async (
        messages: LaneMessage[],
        reason: 'auto' | 'overflow'
      ): Promise<{ messages: LaneMessage[]; before: number; after: number }> => {
        const result = await compactHistory({
          messages,
          instructions,
          reason,
          summarize: (prompt, signal) => summarize({ model, prompt, signal }),
          signal: abort.signal,
        });
        replaceMessages(db, sessionID, result.messages);
        return result;
      };

      let runHistory = history as LaneMessage[];
      let compactionInfo:
        { reason: 'auto' | 'overflow'; before: number; after: number } | undefined;
      if (shouldCompact(estimateTokens(runHistory, instructions), entry.info.limit)) {
        const result = await compact(runHistory, 'auto');
        runHistory = result.messages;
        compactionInfo = { reason: 'auto', before: result.before, after: result.after };
      }

      let lastError: unknown;
      const startRun = (
        messages: LaneMessage[],
        compaction?: { reason: 'auto' | 'overflow'; before: number; after: number }
      ): Promise<ChatRun> =>
        runChat({
          sessionID,
          model,
          modelRef: { providerID: entry.info.provider, id: entry.info.id },
          modelInfo: entry.info,
          root: location,
          messages,
          instructions,
          configPaths: [opts.configPath, join(location, '.lane', 'lane.json')],
          skillsRoot,
          agentID,
          permissionMode,
          context,
          ...(compaction ? { compaction } : {}),
          askForm,
          onError: (error) => {
            lastError = error;
          },
          abortSignal: abort.signal,
        });

      let run: ChatRun;
      try {
        run = await startRun(runHistory, compactionInfo);
        const reader = run.stream.getReader();
        const buffered: unknown[] = [];
        let overflow = false;
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          buffered.push(value);
          const type = (value as { type?: string }).type;
          if (type === 'error' && isContextOverflow(lastError)) {
            overflow = true;
            break;
          }
          // start / start-step 之后才可能有正文或工具；先缓冲到第一个有效 chunk。
          if (type !== 'start' && type !== 'start-step') break;
        }
        if (overflow) {
          // 上游判定超长：取消首轮、压缩后重跑一次。
          await reader.cancel();
          const result = await compact(runHistory, 'overflow');
          runHistory = result.messages;
          compactionInfo = { reason: 'overflow', before: result.before, after: result.after };
          lastError = undefined;
          run = await startRun(runHistory, compactionInfo);
        } else {
          const prefixed = new ReadableStream({
            async start(controller) {
              for (const chunk of buffered) controller.enqueue(chunk);
              try {
                for (;;) {
                  const { done, value } = await reader.read();
                  if (done) break;
                  controller.enqueue(value);
                }
                controller.close();
              } catch (error) {
                controller.error(error);
              }
            },
          });
          run = { ...run, stream: prefixed as typeof run.stream };
        }
      } catch {
        // 同步阶段（转换/建流）失败：中断归内部，其余归上游；不回传原始错误。
        finish();
        const failure = abort.signal.aborted ? INTERNAL_FAILURE : UPSTREAM_FAILURE;
        return fail(res, 500, failure.code, failure.message, failure.retryable);
      }

      // 折叠完成（含失败但未中断时带 metadata.error 的 assistant）后按 id 合并写回；
      // 中断/取消时 msgs 为 undefined，保留已落库的客户端历史。
      void run.messages
        .then((msgs) => {
          if (msgs && msgs.length > 0) {
            mergeMessages(db, sessionID, msgs, { authoritativeMetadata: true });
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
    })
  );

  app.post('/v1/sessions/:id/forms/:formID/reply', (req, res) => {
    const sessionID = String(req.params.id);
    const formID = String(req.params.formID);
    if (!getSession(db, sessionID)) return fail(res, 404, 'not-found', '会话不存在');
    const pending = forms.get(formID);
    if (!pending || pending.sessionID !== sessionID) {
      if (settledForms.get(formID) === sessionID) {
        return fail(res, 409, 'invalid-request', '表单已处理');
      }
      return fail(res, 404, 'not-found', '表单不存在');
    }
    const parsed = LaneFormAnswerSchema.safeParse({ ...req.body, formID });
    if (!parsed.success) return fail(res, 400, 'invalid-request', '答案格式不合法');
    pending.resolve(parsed.data);
    res.json({ ok: true });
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
    const type = (err as { type?: string })?.type;
    if (type === 'entity.parse.failed') {
      fail(res, 400, 'invalid-request', '请求体不是合法 JSON');
      return;
    }
    if (type === 'entity.too.large') {
      fail(res, 400, 'invalid-request', '请求体过大');
      return;
    }
    fail(res, 500, 'internal', '服务器内部错误');
  });

  return app;
}
