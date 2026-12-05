import type { RequestHandler } from 'express';
import { listAgents } from '../../agent/agents';
import { DEFAULT_AGENTS } from '../../agent/defaults';
import type { ServerContext } from '../context';
import { route } from '../http';

export function getAgents(ctx: ServerContext): RequestHandler {
  return route(async (req, res) => {
    const location = await ctx.locationOf(req.query.location);
    res.json({ data: listAgents(ctx.configOf(location)) });
  });
}

export const agentTemplates: RequestHandler = (_req, res) => {
  res.json({ data: DEFAULT_AGENTS });
};
