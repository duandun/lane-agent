import type { RequestHandler } from 'express';
import { SaveSkillRequestSchema } from '@lane/lane-protocol';
import { skillInfo } from '../../agent/skills';
import type { ServerContext } from '../context';
import { fail, route } from '../http';

export function listSkills(ctx: ServerContext): RequestHandler {
  return route(async (req, res) => {
    await ctx.locationOf(req.query.location);
    const source = ctx.plugins.skillSource();
    const entries = source ? await source.list(ctx.skillsRoot) : [];
    res.json({
      data: entries.map((entry) => entry.info),
      ...skillInfo(ctx.skillsRoot),
    });
  });
}

export function saveSkill(ctx: ServerContext): RequestHandler {
  return route(async (req, res) => {
    const parsed = SaveSkillRequestSchema.safeParse(req.body);
    if (!parsed.success) return fail(res, 400, 'invalid-request', '技能参数不合法');
    const source = ctx.plugins.skillSource();
    if (!source?.save) return fail(res, 500, 'internal', '技能来源不可用');
    res.json(await source.save(ctx.skillsRoot, parsed.data));
  });
}
