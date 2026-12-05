import type { RequestHandler } from 'express';
import { resolveLocation } from '../../workspace/locations';
import type { ServerContext } from '../context';
import { toInfo } from '../helpers';
import { fail, route } from '../http';

export function listSessions(ctx: ServerContext): RequestHandler {
  return route(async (req, res) => {
    const limit = Number(req.query.limit);
    const cursor = typeof req.query.cursor === 'string' ? req.query.cursor : undefined;
    const archived = req.query.archived === '1' || req.query.archived === 'true';
    const location =
      typeof req.query.location === 'string' && req.query.location
        ? await resolveLocation(req.query.location)
        : undefined;
    const page = await ctx.store.listSessions({ limit, cursor, archived, location });
    res.json({ data: page.data.map(toInfo), next: page.next });
  });
}

export function createSession(ctx: ServerContext): RequestHandler {
  return route(async (req, res) => {
    const location = await ctx.locationOf(req.body?.location);
    const title = typeof req.body?.title === 'string' && req.body.title ? req.body.title : '新会话';
    const info = toInfo(await ctx.store.createSession({ location, title }));
    res.status(201).json(info);
  });
}

export function getSession(ctx: ServerContext): RequestHandler {
  return route(async (req, res) => {
    const info = await ctx.sessionInfo(String(req.params.id));
    if (!info) return fail(res, 404, 'not-found', '会话不存在');
    res.json(info);
  });
}

export function getMessages(ctx: ServerContext): RequestHandler {
  return route(async (req, res) => {
    const id = String(req.params.id);
    if (!(await ctx.store.getSession(id))) return fail(res, 404, 'not-found', '会话不存在');
    const limit = Number(req.query.limit);
    const cursor = typeof req.query.cursor === 'string' ? req.query.cursor : undefined;
    const page = await ctx.store.listMessages(id, { limit, cursor });
    // 仓储按 seq 倒序翻页，响应页内翻回时间序；跨页整体仍是最新在前。
    res.json({ data: [...page.data].reverse(), next: page.next });
  });
}

// 重命名（设计里的 PATCH/POST 合并成 POST）
export function renameSession(ctx: ServerContext): RequestHandler {
  return route(async (req, res) => {
    const id = String(req.params.id);
    if (!(await ctx.store.getSession(id))) return fail(res, 404, 'not-found', '会话不存在');
    if (typeof req.body?.title !== 'string') {
      return fail(res, 400, 'invalid-request', 'title 必须是字符串');
    }
    const updated = await ctx.store.updateSessionTitle(id, req.body.title);
    res.json(toInfo(updated!));
  });
}

export function deleteSession(ctx: ServerContext): RequestHandler {
  return route(async (req, res) => {
    const id = String(req.params.id);
    if (!(await ctx.store.getSession(id))) return fail(res, 404, 'not-found', '会话不存在');
    if (ctx.runningOf(id).running) {
      return fail(res, 409, 'invalid-request', '会话正在运行', true);
    }
    ctx.cancelSessionForms(id);
    await ctx.store.deleteSession(id);
    ctx.running.delete(id);
    res.json({ ok: true });
  });
}
