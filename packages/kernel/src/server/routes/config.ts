import type { RequestHandler } from 'express';
import { AgentWriteSchema, ModelPatchSchema, ModelWriteSchema } from '@lane/lane-protocol';
import {
  ConfigApiError,
  deleteAgent,
  deleteModel,
  ensureIdentity,
  patchModel,
  readConfigLayers,
  seedAgents,
  writeAgent,
  writeModel,
} from '../../config/api';
import type { ServerContext } from '../context';
import { configResult, fail, route } from '../http';

export function getConfig(ctx: ServerContext): RequestHandler {
  return route(async (req, res) => {
    const location = await ctx.locationOf(req.query.location);
    let layers: ReturnType<typeof readConfigLayers>;
    try {
      layers = readConfigLayers(ctx.opts.configPath, location);
    } catch (err) {
      if (err instanceof ConfigApiError) return fail(res, err.status, err.code, err.message);
      throw err;
    }
    const layer = req.query.layer;
    const config =
      layer === 'global' ? layers.global : layer === 'project' ? layers.project : layers.merged;
    res.json({ config });
  });
}

export function putModel(ctx: ServerContext): RequestHandler {
  return route(async (req, res) => {
    const parsed = ModelWriteSchema.safeParse(req.body);
    if (!parsed.success) return fail(res, 400, 'invalid-request', '模型配置不合法');
    configResult(res, () =>
      writeModel(
        ctx.opts.configPath,
        String(req.params.providerID),
        String(req.params.modelID),
        parsed.data
      )
    );
  });
}

export function patchModelRoute(ctx: ServerContext): RequestHandler {
  return route(async (req, res) => {
    const parsed = ModelPatchSchema.safeParse(req.body);
    if (!parsed.success) return fail(res, 400, 'invalid-request', '模型配置不合法');
    configResult(res, () =>
      patchModel(
        ctx.opts.configPath,
        String(req.params.providerID),
        String(req.params.modelID),
        parsed.data
      )
    );
  });
}

export function deleteModelRoute(ctx: ServerContext): RequestHandler {
  return route(async (req, res) => {
    configResult(res, () =>
      deleteModel(ctx.opts.configPath, String(req.params.providerID), String(req.params.modelID))
    );
  });
}

export function putAgent(ctx: ServerContext): RequestHandler {
  return route(async (req, res) => {
    const parsed = AgentWriteSchema.safeParse(req.body);
    if (!parsed.success) return fail(res, 400, 'invalid-request', '角色配置不合法');
    const location = await ctx.locationOf(req.query.location);
    configResult(res, () => writeAgent(location, String(req.params.id), parsed.data));
  });
}

export function deleteAgentRoute(ctx: ServerContext): RequestHandler {
  return route(async (req, res) => {
    const location = await ctx.locationOf(req.query.location);
    configResult(res, () => deleteAgent(location, String(req.params.id)));
  });
}

export function seedAgentTemplates(ctx: ServerContext): RequestHandler {
  return route(async (req, res) => {
    const location = await ctx.locationOf(req.query.location);
    res.json({ seeded: seedAgents(location) });
  });
}

export function ensureIdentityRoute(ctx: ServerContext): RequestHandler {
  return (_req, res) => {
    try {
      res.json({ path: ensureIdentity(ctx.opts.configPath) });
    } catch (err) {
      if (err instanceof ConfigApiError) return fail(res, err.status, err.code, err.message);
      throw err;
    }
  };
}
