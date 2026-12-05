import { randomUUID } from 'node:crypto';
import {
  appendFile,
  copyFile,
  mkdir,
  readdir,
  readFile,
  rename,
  rm,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, relative, sep } from 'node:path';
import type { RequestHandler } from 'express';
import {
  FileBytesSchema,
  FileUploadChunkSchema,
  FileUploadStartSchema,
  type FileEntry,
} from '@lane/lane-protocol';
import { resolveWithin } from '../../tools';
import type { ServerContext } from '../context';
import { fail, route } from '../http';

/** 读取工作区内文本文件；超过 1MB 拒绝。 */
export function readFileRoute(ctx: ServerContext): RequestHandler {
  return route(async (req, res) => {
    const location = await ctx.locationOf(req.query.location);
    const path = typeof req.query.path === 'string' ? req.query.path : '';
    if (!path) return fail(res, 400, 'invalid-request', '缺少 path');
    let target: string;
    try {
      target = await resolveWithin(location, path);
    } catch {
      return fail(res, 400, 'invalid-request', '路径越界');
    }
    let content: string;
    try {
      content = await readFile(target, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        return fail(res, 404, 'not-found', '文件不存在');
      }
      throw error;
    }
    if (Buffer.byteLength(content, 'utf8') > 1024 * 1024) {
      return fail(res, 400, 'invalid-request', '文件超过 1MB');
    }
    res.json({ content });
  });
}

/** 列出工作区目录；目录优先，再按名称排序。 */
export function listFiles(ctx: ServerContext): RequestHandler {
  return route(async (req, res) => {
    const location = await ctx.locationOf(req.query.location);
    const dir = typeof req.query.dir === 'string' && req.query.dir ? req.query.dir : '.';
    let target: string;
    try {
      target = await resolveWithin(location, dir);
    } catch {
      return fail(res, 400, 'invalid-request', '路径越界');
    }
    let dirents;
    try {
      dirents = await readdir(target, { withFileTypes: true });
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'ENOENT') return fail(res, 404, 'not-found', '目录不存在');
      if (code === 'ENOTDIR') return fail(res, 400, 'invalid-request', '路径不是目录');
      throw error;
    }
    const entries: FileEntry[] = dirents
      .map((entry) => ({
        name: entry.name,
        path: relative(location, join(target, entry.name)).split(sep).join('/'),
        dir: entry.isDirectory(),
      }))
      .sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name));
    res.json({ entries });
  });
}

/** 把 base64 内容写入工作区；单文件上限 100MB。 */
export function writeFileBytes(ctx: ServerContext): RequestHandler {
  return route(async (req, res) => {
    const location = await ctx.locationOf(req.query.location);
    const path = typeof req.query.path === 'string' ? req.query.path : '';
    const parsed = FileBytesSchema.safeParse(req.body);
    if (!path || !parsed.success) {
      return fail(res, 400, 'invalid-request', '缺少 path 或 data');
    }
    const body = Buffer.from(parsed.data.data, 'base64');
    if (body.byteLength > 100 * 1024 * 1024) {
      return fail(res, 400, 'invalid-request', '文件超过 100MB');
    }
    let target: string;
    try {
      target = await resolveWithin(location, path);
    } catch {
      return fail(res, 400, 'invalid-request', '路径越界');
    }
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, body);
    res.json({ ok: true });
  });
}

/** 分片上传：临时文件放系统临时目录，complete 后再原子落到工作区。 */
export function startUpload(ctx: ServerContext): RequestHandler {
  return route(async (req, res) => {
    const location = await ctx.locationOf(req.query.location);
    const parsed = FileUploadStartSchema.safeParse(req.body);
    if (!parsed.success) return fail(res, 400, 'invalid-request', '缺少 path');
    let target: string;
    try {
      target = await resolveWithin(location, parsed.data.path);
    } catch {
      return fail(res, 400, 'invalid-request', '路径越界');
    }
    const id = randomUUID();
    const temp = join(tmpdir(), 'lane-uploads', `${id}.part`);
    await mkdir(dirname(temp), { recursive: true });
    await writeFile(temp, Buffer.alloc(0));
    ctx.uploads.set(id, { target, temp, size: 0, nextIndex: 0 });
    res.json({ uploadId: id });
  });
}

export function uploadChunk(ctx: ServerContext): RequestHandler {
  return route(async (req, res) => {
    const id = String(req.params.id);
    const upload = ctx.uploads.get(id);
    if (!upload) return fail(res, 404, 'not-found', '上传任务不存在');
    const parsed = FileUploadChunkSchema.safeParse(req.body);
    if (!parsed.success) return fail(res, 400, 'invalid-request', 'chunk 格式不合法');
    if (parsed.data.index !== upload.nextIndex) {
      return fail(res, 400, 'invalid-request', '分片顺序不合法');
    }
    const chunk = Buffer.from(parsed.data.data, 'base64');
    if (upload.size + chunk.byteLength > ctx.uploadMaxBytes) {
      ctx.uploads.delete(id);
      await rm(upload.temp, { force: true });
      return fail(res, 400, 'invalid-request', '文件超过 100MB');
    }
    await appendFile(upload.temp, chunk);
    upload.size += chunk.byteLength;
    upload.nextIndex += 1;
    res.json({ ok: true });
  });
}

export function completeUpload(ctx: ServerContext): RequestHandler {
  return route(async (req, res) => {
    const id = String(req.params.id);
    const upload = ctx.uploads.get(id);
    if (!upload) return fail(res, 404, 'not-found', '上传任务不存在');
    // 先摘掉任务，避免并发的第二次 complete 和清理过程抢同一个临时文件。
    ctx.uploads.delete(id);
    await mkdir(dirname(upload.target), { recursive: true });
    const partial = `${upload.target}.${randomUUID()}.part`;
    try {
      await copyFile(upload.temp, partial);
      await rename(partial, upload.target);
      res.json({ path: upload.target, size: upload.size });
    } finally {
      await rm(upload.temp, { force: true });
      await rm(partial, { force: true });
    }
  });
}

export function cancelUpload(ctx: ServerContext): RequestHandler {
  return route(async (req, res) => {
    const id = String(req.params.id);
    const upload = ctx.uploads.get(id);
    if (upload) {
      ctx.uploads.delete(id);
      await rm(upload.temp, { force: true });
    }
    res.json({ ok: true });
  });
}

/** 写入工作区文本文件；单文件上限 1MB。 */
export function writeFileText(ctx: ServerContext): RequestHandler {
  return route(async (req, res) => {
    const location = await ctx.locationOf(req.query.location);
    const path = typeof req.query.path === 'string' ? req.query.path : '';
    const content = req.body?.content;
    if (!path || typeof content !== 'string') {
      return fail(res, 400, 'invalid-request', '缺少 path 或 content');
    }
    if (Buffer.byteLength(content, 'utf8') > 1024 * 1024) {
      return fail(res, 400, 'invalid-request', '文件超过 1MB');
    }
    let target: string;
    try {
      target = await resolveWithin(location, path);
    } catch {
      return fail(res, 400, 'invalid-request', '路径越界');
    }
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, content, 'utf8');
    res.json({ ok: true });
  });
}
