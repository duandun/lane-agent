import type { RequestHandler } from 'express';
import type { ServerContext } from '../context';
import { fail, route } from '../http';

export function interrupt(ctx: ServerContext): RequestHandler {
  return route(async (req, res) => {
    const id = String(req.params.id);
    if (!(await ctx.store.getSession(id))) return fail(res, 404, 'not-found', '会话不存在');
    ctx.runningOf(id).abort?.abort();
    res.json({ ok: true });
  });
}
