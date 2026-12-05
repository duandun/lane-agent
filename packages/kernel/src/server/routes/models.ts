import type { RequestHandler } from 'express';
import { catalog, supportedEntries } from '../../agent/models';
import type { ServerContext } from '../context';
import { route } from '../http';

export function listModels(ctx: ServerContext): RequestHandler {
  return route(async (req, res) => {
    const location = await ctx.locationOf(req.query.location);
    const data = supportedEntries(catalog(ctx.configOf(location)), (entry) =>
      ctx.plugins.supportsModel(entry)
    ).map((entry) => entry.info);
    res.json({ data });
  });
}
