import type { RequestHandler } from 'express';
import { LaneFormAnswerSchema } from '@lane/lane-protocol';
import type { ServerContext } from '../context';
import { fail, route } from '../http';

export function replyForm(ctx: ServerContext): RequestHandler {
  return route(async (req, res) => {
    const sessionID = String(req.params.id);
    const formID = String(req.params.formID);
    if (!(await ctx.store.getSession(sessionID))) {
      return fail(res, 404, 'not-found', '会话不存在');
    }
    const pending = ctx.forms.get(formID);
    if (!pending || pending.sessionID !== sessionID) {
      if (ctx.settledForms.get(formID) === sessionID) {
        return fail(res, 409, 'invalid-request', '表单已处理');
      }
      return fail(res, 404, 'not-found', '表单不存在');
    }
    const parsed = LaneFormAnswerSchema.safeParse({ ...req.body, formID });
    if (!parsed.success) return fail(res, 400, 'invalid-request', '答案格式不合法');
    pending.resolve(parsed.data);
    res.json({ ok: true });
  });
}
