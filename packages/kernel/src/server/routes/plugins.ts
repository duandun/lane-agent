import type { RequestHandler } from 'express';
import { createPluginHost, loadProfilePlugins } from '@lane/lane-plugin';
import { resolveBuiltinProfile } from '../../plugins/profiles';
import type { ServerContext } from '../context';
import { fail, route } from '../http';

export function listPlugins(ctx: ServerContext): RequestHandler {
  return route(async (req, res) => {
    const requested = typeof req.query.profile === 'string' ? req.query.profile : undefined;
    if (!requested) {
      res.json({
        ...ctx.plugins.snapshot(),
        sources: ctx.sourceDiagnostics,
        storage: ctx.storageID,
      });
      return;
    }
    // 诊断指定 profile 时在临时宿主里加载一遍，拿到实际状态和注册项后丢弃。
    const profile = resolveBuiltinProfile(requested);
    if (!profile) {
      fail(res, 404, 'not-found', '未知插件 profile');
      return;
    }
    const inspect = createPluginHost();
    await loadProfilePlugins(inspect, profile, {
      config: ctx.pluginBaseConfig,
      runtime: ctx.opts.pluginConfig,
    });
    const snapshot = inspect.snapshot();
    res.json({
      ...snapshot,
      storage: ctx.storageID,
      sources: profile.plugins.map((plugin) => ({
        id: plugin.manifest.id,
        module: '<profile>',
        status: snapshot.plugins.find((item) => item.id === plugin.manifest.id)?.status ?? 'failed',
      })),
    });
  });
}

/** 插件 renderer 资源：只服务启动配置里声明过的本地文件，带鉴权和 CORS。 */
export function getPluginRenderer(ctx: ServerContext): RequestHandler {
  return (req, res) => {
    const file = ctx.rendererPaths.get(String(req.params.id));
    if (!file) return fail(res, 404, 'not-found', '插件没有 renderer 入口');
    res.type('text/javascript');
    res.setHeader('Cache-Control', 'no-cache');
    res.sendFile(file, (error) => {
      if (!error || res.headersSent) return;
      fail(res, 404, 'not-found', 'renderer 不存在');
    });
  };
}
