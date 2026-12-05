import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import { requireToken } from './auth';
import { createServerContext } from './context';
import { fail } from './http';
import { agentTemplates, getAgents } from './routes/agents';
import { chat } from './routes/chat';
import {
  deleteAgentRoute,
  deleteModelRoute,
  ensureIdentityRoute,
  getConfig,
  patchModelRoute,
  putAgent,
  putModel,
  seedAgentTemplates,
} from './routes/config';
import {
  cancelUpload,
  completeUpload,
  listFiles,
  readFileRoute,
  startUpload,
  uploadChunk,
  writeFileBytes,
  writeFileText,
} from './routes/files';
import { replyForm } from './routes/forms';
import { generate } from './routes/generate';
import { health } from './routes/health';
import { serverInfo } from './routes/info';
import { interrupt } from './routes/interrupt';
import { resolveLocationRoute } from './routes/locations';
import { listModels } from './routes/models';
import { getPluginRenderer, listPlugins } from './routes/plugins';
import {
  createSession,
  deleteSession,
  getMessages,
  getSession,
  listSessions,
  renameSession,
} from './routes/sessions';
import { listSkills, saveSkill } from './routes/skills';
import { steer } from './routes/steer';
import type { LaneServerOptions } from './types';

export type { LaneServerOptions } from './types';
export { issueToken } from './auth';

export type LaneServer = {
  app: Express;
  /** 关闭插件宿主和存储；调用方负责先关 HTTP server。 */
  close: () => Promise<void>;
};

/**
 * 创建挂好路由与中间件的 express app；不 listen，由调用方 app.listen(port)。
 * 每个请求的实现放在 ./routes 下的独立函数里，这个文件只负责装配。
 */
export async function createLaneServer(opts: LaneServerOptions): Promise<LaneServer> {
  const app = express();
  const ctx = await createServerContext(opts);
  const close = async (): Promise<void> => {
    ctx.plugins.close();
    await ctx.store.close();
  };

  const cors = new Set(opts.cors ?? ['http://localhost:5173']);
  app.use((req, res, next) => {
    const origin = req.headers.origin;
    if (origin && cors.has(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Headers', 'authorization, content-type');
      res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS');
      res.setHeader('Access-Control-Max-Age', '86400');
    }
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  });

  app.use('/v1', requireToken(opts.token), express.json({ type: () => true, limit: '40mb' }));

  app.get('/v1/health', health);
  app.get('/v1/plugins', listPlugins(ctx));
  app.get('/v1/plugins/:id/renderer', getPluginRenderer(ctx));
  app.get('/v1/info', serverInfo(ctx));
  app.get('/v1/models', listModels(ctx));
  app.get('/v1/agents', getAgents(ctx));
  app.get('/v1/agents/templates', agentTemplates);
  app.get('/v1/config', getConfig(ctx));
  app.put('/v1/config/models/:providerID/:modelID', putModel(ctx));
  app.patch('/v1/config/models/:providerID/:modelID', patchModelRoute(ctx));
  app.delete('/v1/config/models/:providerID/:modelID', deleteModelRoute(ctx));
  app.put('/v1/config/agents/:id', putAgent(ctx));
  app.delete('/v1/config/agents/:id', deleteAgentRoute(ctx));
  app.post('/v1/config/agents/seed', seedAgentTemplates(ctx));
  app.post('/v1/config/identity', ensureIdentityRoute(ctx));
  app.get('/v1/skills', listSkills(ctx));
  app.post('/v1/skills', saveSkill(ctx));
  app.get('/v1/locations/resolve', resolveLocationRoute);
  app.get('/v1/files', readFileRoute(ctx));
  app.get('/v1/files/list', listFiles(ctx));
  app.post('/v1/files/bytes', writeFileBytes(ctx));
  app.post('/v1/files/uploads', startUpload(ctx));
  app.post('/v1/files/uploads/:id/chunks', uploadChunk(ctx));
  app.post('/v1/files/uploads/:id/complete', completeUpload(ctx));
  app.delete('/v1/files/uploads/:id', cancelUpload(ctx));
  app.post('/v1/files', writeFileText(ctx));
  app.post('/v1/generate', generate(ctx));
  app.get('/v1/sessions', listSessions(ctx));
  app.post('/v1/sessions', createSession(ctx));
  app.get('/v1/sessions/:id', getSession(ctx));
  app.get('/v1/sessions/:id/messages', getMessages(ctx));
  app.post('/v1/sessions/:id', renameSession(ctx));
  app.delete('/v1/sessions/:id', deleteSession(ctx));
  app.post('/v1/chat', chat(ctx));
  app.post('/v1/sessions/:id/forms/:formID/reply', replyForm(ctx));
  app.post('/v1/sessions/:id/interrupt', interrupt(ctx));
  app.post('/v1/sessions/:id/steer', steer(ctx));

  app.use('/v1', (_req, res) => fail(res, 404, 'not-found', '接口不存在'));

  // 不向客户端泄露堆栈；JSON 解析失败单独归为 invalid-request。
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    const type = (err as { type?: string })?.type;
    if (type === 'entity.parse.failed') {
      fail(res, 400, 'invalid-request', '请求体不是合法 JSON');
      return;
    }
    if (type === 'entity.too.large') {
      fail(res, 400, 'invalid-request', '请求体过大');
      return;
    }
    fail(res, 500, 'internal', '服务器内部错误');
  });

  return { app, close };
}
