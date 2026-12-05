import { dirname } from 'node:path';
import type { RequestHandler } from 'express';
import type { ServerContext } from '../context';

export function serverInfo(ctx: ServerContext): RequestHandler {
  return (_req, res) => {
    // 双击启动时 cwd 可能是文件系统根目录，填进项目目录没有意义（与旧 app:info 一致）。
    const cwd = ctx.opts.defaultLocation;
    res.json({
      cwd: dirname(cwd) === cwd ? '' : cwd,
      platform: process.platform,
      arch: process.arch,
    });
  };
}
