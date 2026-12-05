import type { RequestHandler } from 'express';
import { catalog, type KernelModelAdapter } from '../../agent/models';
import type { ServerContext } from '../context';
import { route } from '../http';

export function listModels(ctx: ServerContext): RequestHandler {
  return route(async (req, res) => {
    const location = await ctx.locationOf(req.query.location);
    const adapters = ctx.plugins.models() as KernelModelAdapter[];
    const data = catalog(ctx.configOf(location))
      .filter((entry) => adapters.some((adapter) => adapter.supports(entry)))
      .map((entry) => entry.info);
    res.json({ data });
  });
}
