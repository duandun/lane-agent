import type { RequestHandler } from 'express';
import { SteerRequestSchema } from '@lane/lane-protocol';
import type { ServerContext } from '../context';
import { fail, route } from '../http';

// 运行中追问：注入当前 generation 的下一个 step；未运行时由客户端退回普通发送。
export function steer(ctx: ServerContext): RequestHandler {
  return route(async (req, res) => {
    const id = String(req.params.id);
    if (!(await ctx.store.getSession(id))) return fail(res, 404, 'not-found', '会话不存在');
    const parsed = SteerRequestSchema.safeParse(req.body ?? {});
    if (!parsed.success) return fail(res, 400, 'invalid-request', 'steer 格式不合法');
    const state = ctx.runningOf(id);
    if (!state.running || !state.steering) {
      return fail(res, 409, 'invalid-request', '会话未在运行', true);
    }
    void state.steering.current
      .steer(parsed.data.text, parsed.data.id ? { id: parsed.data.id } : undefined)
      .then((outcome) => {
        if (outcome.type === 'not-delivered') {
          console.warn('追问未送达:', outcome.reason);
        }
      });
    res.status(202).json({ ok: true });
  });
}
