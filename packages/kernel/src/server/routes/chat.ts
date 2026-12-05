import { Readable } from 'node:stream';
import { join } from 'node:path';
import type { RequestHandler } from 'express';
import {
  createUIMessageStreamResponse,
  experimental_createSteering,
  safeValidateUIMessages,
} from 'ai';
import { MessageNotFoundError, type StoredSession } from '@lane/lane-plugin';
import type { LaneMessage } from '@lane/lane-protocol';
import { startChat } from '../../agent';
import { loadLaneConfig } from '../../config';
import { resolveLocation } from '../../workspace/locations';
import type { ServerContext } from '../context';
import { fail, route } from '../http';

// 唯一运行入口：body 里是完整 UIMessage 历史（含本轮 user 消息），
// 审批、文本、工具结果都走 UI message stream，响应体供 useChat 消费。
export function chat(ctx: ServerContext): RequestHandler {
  return route(async (req, res) => {
    const body = req.body ?? {};
    const messages = body.messages;
    if (!Array.isArray(messages) || messages.length === 0) {
      return fail(res, 400, 'invalid-request', '缺少 messages');
    }
    if (messages.length > 500) {
      return fail(res, 400, 'invalid-request', '消息数量超过上限');
    }

    let sessionID: string;
    let session: StoredSession;
    if (typeof body.sessionID === 'string' && body.sessionID) {
      sessionID = body.sessionID;
      const existing = await ctx.store.getSession(sessionID);
      if (!existing) return fail(res, 404, 'not-found', '会话不存在');
      session = existing;
    } else {
      const location = await ctx.locationOf(body.location);
      session = await ctx.store.createSession({ location, title: '新会话' });
      sessionID = session.id;
    }
    const state = ctx.runningOf(sessionID);
    if (state.running) return fail(res, 409, 'invalid-request', '会话正在运行', true);

    // 先同步占住运行位：等待期间到达的 /steer 才有对象可注入，也避免并发请求同时通过检查。
    const abort = new AbortController();
    state.running = true;
    state.abort = abort;
    state.steering = { current: experimental_createSteering() };
    const finish = (): void => {
      state.running = false;
      state.abort = undefined;
      state.steering = undefined;
    };

    try {
      // 信任边界交给 AI SDK：非法消息直接 400，而不是 500。
      const validated = await safeValidateUIMessages<LaneMessage>({ messages });
      if (!validated.success) {
        finish();
        return fail(res, 400, 'invalid-request', 'messages 形状不合法');
      }

      const location = await resolveLocation(session.location);
      const loaded = loadLaneConfig({ globalPath: ctx.opts.configPath, location });
      const config = loaded.config;
      const agentID = typeof body.agent === 'string' && body.agent ? body.agent : undefined;
      const permissionMode =
        body.permissionMode === 'workspace' || body.permissionMode === 'full'
          ? body.permissionMode
          : body.permissionMode === 'read-only' || body.permissionMode === undefined
            ? 'read-only'
            : undefined;
      if (!permissionMode) {
        finish();
        return fail(res, 400, 'invalid-request', 'permissionMode 不合法');
      }
      const skillIDs = Array.isArray(body.skills)
        ? body.skills.filter((id: unknown): id is string => typeof id === 'string')
        : [];

      try {
        await ctx.store.mergeMessages(sessionID, validated.data, {
          ...(typeof body.truncateAfter === 'string' && body.truncateAfter
            ? { truncateAfter: body.truncateAfter }
            : {}),
        });
      } catch (error) {
        if (error instanceof MessageNotFoundError) {
          finish();
          return fail(res, 400, 'invalid-request', 'truncateAfter 指向的消息不存在');
        }
        throw error;
      }

      const history = await ctx.store.listAllMessages(sessionID);
      const current = await ctx.store.getSession(sessionID);
      if (current?.title === '新会话') {
        const first = history.find((message) => message.role === 'user');
        // 跳过用于模型的首行文件清单，标题取用户真正输入的文字。
        const text = first?.parts.find(
          (p) =>
            p.type === 'text' &&
            (p.providerMetadata as { lane?: { kind?: string } } | undefined)?.lane?.kind !== 'files'
        ) as { text?: unknown } | undefined;
        if (typeof text?.text === 'string' && text.text) {
          await ctx.store.updateSessionTitle(sessionID, text.text.slice(0, 30));
        }
      }

      const skillSource = ctx.plugins.skillSource();
      let started;
      try {
        started = await startChat({
          scope: {
            sessionID,
            root: location,
            configPaths: [ctx.opts.configPath, join(location, '.lane', 'lane.json')],
            skillsRoot: ctx.skillsRoot,
            askForm: ctx.askForm,
            toolResolver: (context) => ctx.plugins.resolveTools(context),
            viewDefinitions: ctx.plugins.views(),
            requiresApproval: ctx.approvalOf(permissionMode),
            abortSignal: abort.signal,
            dev: ctx.opts.dev,
          },
          config,
          messages: history as LaneMessage[],
          modelRef: body.model as { providerID: string; id: string } | undefined,
          agentID,
          skillIDs,
          instructionPaths: loaded.instructionPaths,
          resolveModel: ctx.plugins.resolveModel,
          supportsModel: ctx.plugins.supportsModel,
          summarize: ctx.opts.summarize,
          resolveSkills: skillSource ? (ids, root) => skillSource.resolve(ids, root) : undefined,
          persistHistory: (next) => ctx.store.replaceMessages(sessionID, next),
          steering: state.steering,
        });
      } catch {
        finish();
        return fail(res, 500, 'internal', '运行失败');
      }
      if (!started.ok) {
        finish();
        const { status, code, message, retryable } = started.failure;
        return fail(res, status, code, message, retryable);
      }
      const run = started.run;

      // 折叠完成（含失败但未中断时带 metadata.error 的 assistant）后按 id 合并写回；
      // 中断/取消时 msgs 为 undefined，保留已落库的客户端历史。
      void run.messages
        .then(async (msgs) => {
          if (msgs && msgs.length > 0) {
            await ctx.store.mergeMessages(sessionID, msgs, { authoritativeMetadata: true });
          }
        })
        .catch((err: unknown) => {
          // 落库失败不阻塞本轮响应，只记脱敏日志；finally 负责清 running/abort。
          console.error('持久化本轮消息失败:', err instanceof Error ? err.message : String(err));
        })
        .finally(finish);

      const response = createUIMessageStreamResponse({ stream: run.stream });
      for (const [key, value] of response.headers) res.setHeader(key, value);
      res.status(response.status);
      if (response.body) Readable.fromWeb(response.body as any).pipe(res);
      else res.end();
      // 客户端中途断开（未正常收完）时中止本轮，避免会话卡在 running 状态。
      res.on('close', () => {
        if (!res.writableEnded) abort.abort();
      });
    } catch (error) {
      finish();
      throw error;
    }
  });
}
