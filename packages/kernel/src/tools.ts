import { spawn } from 'node:child_process';
import { readFile, realpath, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import fg from 'fast-glob';
import { z } from 'zod';
import { fileDiffView, searchView, terminalView } from '@lane/lane-protocol';
import { extractDocumentText } from './documents';

import type { PluginTool, ToolContext } from '@lane/lane-plugin';

export type { ToolContext };

/** 工具统一形状由插件契约定义；内核保留别名，避免大面积改调用点。 */
export type KernelTool = PluginTool;

/** read 单次返回字符上限；超过时截断，避免单个大文件把模型请求体撑爆。 */
const READ_MAX_CHARS = 100_000;

/** Windows 下盘符与大小写都可能不一致，比较前统一折叠。 */
function fold(p: string): string {
  return process.platform === 'win32' ? p.toLowerCase() : p;
}

/** 判断 target 是否在 base 内（target 与 base 均已折叠大小写）。 */
function inside(base: string, target: string): boolean {
  return target === base || target.startsWith(base + path.sep);
}

/** 词法校验：p 解析后必须仍在 root 内（防 ../ 与绝对路径），不触碰文件系统。 */
function ensureWithinLexical(root: string, p: string): void {
  const rel = path.relative(fold(path.resolve(root)), fold(path.resolve(root, p)));
  if (rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel)) {
    throw new Error(`路径越界：${p}`);
  }
}

/**
 * 把相对路径解析到 root 内：先词法校验，再用 realpath 防软链接逃逸。
 * 目标不存在时（写新文件）校验最近的已存在父目录。
 */
export async function resolveWithin(root: string, p: string): Promise<string> {
  ensureWithinLexical(root, p);
  const target = path.resolve(root, p);

  const realBase = await realpath(path.resolve(root));
  try {
    const real = await realpath(target);
    if (!inside(fold(realBase), fold(real))) throw new Error(`路径越界：${p}`);
    return real;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    // 目标不存在时向上找最近的已存在父目录，允许写新文件/新嵌套目录，同时防软链接逃逸。
    let parent = path.dirname(target);
    for (;;) {
      try {
        const realParent = await realpath(parent);
        if (!inside(fold(realBase), fold(realParent))) throw new Error(`路径越界：${p}`);
        return target;
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
        const next = path.dirname(parent);
        if (next === parent) throw new Error(`路径越界：${p}`);
        parent = next;
      }
    }
  }
}

type ShellResult = { code: number; stdout: string; stderr: string; missing?: boolean };

function spawnShell(
  file: string,
  args: string[],
  cwd: string,
  timeoutMs: number
): Promise<ShellResult> {
  return new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let settled = false;
    const finish = (result: ShellResult) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };
    let child;
    try {
      child = spawn(file, args, { cwd, windowsHide: true });
    } catch (err) {
      finish({ code: 127, stdout, stderr: String(err), missing: true });
      return;
    }
    const timer = setTimeout(() => {
      const label = timeoutMs % 1000 === 0 ? `${timeoutMs / 1000}s` : `${timeoutMs}ms`;
      stderr += `\n命令超时（${label}）`;
      child.kill();
    }, timeoutMs);
    child.stdout?.on('data', (chunk) => (stdout += String(chunk)));
    child.stderr?.on('data', (chunk) => (stderr += String(chunk)));
    child.on('error', (err: NodeJS.ErrnoException) => {
      clearTimeout(timer);
      finish({ code: 127, stdout, stderr: stderr + String(err), missing: err.code === 'ENOENT' });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      finish({ code: code ?? 1, stdout, stderr });
    });
  });
}

/** 默认 10s 超时的命令执行；Windows 优先 pwsh，缺失时回退 cmd。 */
export async function runShell(
  command: string,
  opts: { cwd: string; timeoutMs?: number }
): Promise<{ code: number; stdout: string; stderr: string }> {
  const timeoutMs = opts.timeoutMs ?? 10_000;
  const run = async (): Promise<ShellResult> => {
    if (process.platform !== 'win32') {
      return spawnShell('sh', ['-c', command], opts.cwd, timeoutMs);
    }
    const pwsh = await spawnShell('pwsh', ['-NoProfile', '-Command', command], opts.cwd, timeoutMs);
    if (!pwsh.missing) return pwsh;
    return spawnShell('cmd', ['/d', '/s', '/c', command], opts.cwd, timeoutMs);
  };
  const { code, stdout, stderr } = await run();
  return { code, stdout, stderr };
}

const toPosix = (p: string) => p.split(path.sep).join('/');
const IGNORE = ['**/node_modules/**', '**/.git/**'];

const readSchema = z.object({
  path: z.string(),
  /** 起始行号，从 1 开始；不传表示从第一行开始。 */
  offset: z.number().int().min(1).optional(),
  /** 最多读取的行数；不传表示读到文件末尾。 */
  limit: z.number().int().min(1).max(5000).optional(),
});
const writeSchema = z.object({ path: z.string(), content: z.string() });
const editSchema = z.object({ path: z.string(), oldString: z.string(), newString: z.string() });
const bashSchema = z.object({ command: z.string() });
const grepSchema = z.object({ pattern: z.string(), path: z.string().optional() });
const globSchema = z.object({ pattern: z.string() });

/** 工作区文件工具；read/grep/glob 只读免审批，write/bash 需审批。 */
export function makeFileTools(
  root: string
): Record<'read' | 'write' | 'edit' | 'bash' | 'grep' | 'glob', KernelTool> {
  return {
    read: {
      name: 'read',
      description:
        'Read a text file, or extract text from PDF / Word (.docx) / Excel (.xlsx) files. Use offset (1-based line) and limit to page through large files; without them the first 100k characters are returned.',
      schema: readSchema,
      requiresPermission: false,
      async execute(input) {
        const { path: p, offset, limit } = readSchema.parse(input);
        const file = await resolveWithin(root, p);
        const content = (await extractDocumentText(file)) ?? (await readFile(file, 'utf8'));
        if (offset !== undefined || limit !== undefined) {
          const lines = content.split(/\r?\n/);
          const start = Math.min(Math.max(offset ?? 1, 1), lines.length + 1);
          const end =
            limit === undefined ? lines.length : Math.min(start + limit - 1, lines.length);
          const selected = lines.slice(start - 1, end).join('\n');
          // 单行可能极长（压缩后的 JS/HTML），区间内也要再按字符兜底。
          const clipped = selected.slice(0, READ_MAX_CHARS);
          return {
            path: p,
            content: clipped,
            startLine: start,
            endLine: end,
            totalLines: lines.length,
            hasMore: end < lines.length,
            ...(clipped.length < selected.length ? { truncated: true } : {}),
          };
        }
        // 不传区间时整文件读取；超过上限截断，避免把下一次模型请求撑爆（413）。
        if (content.length > READ_MAX_CHARS) {
          return {
            path: p,
            content: content.slice(0, READ_MAX_CHARS),
            truncated: true,
            totalLength: content.length,
          };
        }
        return { path: p, content };
      },
    },
    write: {
      name: 'write',
      description: 'Write content to a file in the workspace (overwrites)',
      schema: writeSchema,
      requiresPermission: true,
      present(input) {
        const views = fileDiffView('write', input);
        return views ? [views] : undefined;
      },
      async execute(input) {
        const { path: p, content } = writeSchema.parse(input);
        await writeFile(await resolveWithin(root, p), content, 'utf8');
        return { path: p };
      },
    },
    edit: {
      name: 'edit',
      description:
        'Replace a unique, exact occurrence of oldString with newString in a workspace file',
      schema: editSchema,
      requiresPermission: true,
      present(input) {
        const views = fileDiffView('edit', input);
        return views ? [views] : undefined;
      },
      async execute(input) {
        const { path: p, oldString, newString } = editSchema.parse(input);
        if (!oldString) throw new Error('oldString 不能为空');
        if (oldString === newString) throw new Error('oldString 与 newString 相同');
        const file = await resolveWithin(root, p);
        const content = await readFile(file, 'utf8');
        const at = content.indexOf(oldString);
        if (at === -1) throw new Error(`未找到要替换的文本：${p}`);
        // 多处命中说明片段不够唯一，拒绝替换，让模型给更长的上下文。
        if (content.indexOf(oldString, at + 1) !== -1) {
          throw new Error(`要替换的文本在 ${p} 中出现多次，请提供更长的唯一片段`);
        }
        await writeFile(
          file,
          content.slice(0, at) + newString + content.slice(at + oldString.length),
          'utf8'
        );
        return { path: p };
      },
    },
    bash: {
      name: 'bash',
      description: 'Run a shell command in the workspace root',
      schema: bashSchema,
      requiresPermission: true,
      present(input, output) {
        const view = terminalView('bash', input, output);
        return view ? [view] : undefined;
      },
      async execute(input) {
        const { command } = bashSchema.parse(input);
        return runShell(command, { cwd: root });
      },
    },
    grep: {
      name: 'grep',
      description:
        'Search workspace files line by line with a regex; returns matching files, line numbers, and text',
      schema: grepSchema,
      requiresPermission: false,
      present(input, output) {
        const view = searchView('grep', input, output);
        return view ? [view] : undefined;
      },
      async execute(input) {
        const { pattern, path: p } = grepSchema.parse(input);
        const target = await resolveWithin(root, p ?? '.');
        // root 可能是符号链接（如 macOS /var → /private/var），rel 统一按 realpath 后的根计算。
        const base = await realpath(root);
        const re = new RegExp(pattern);
        const info = await stat(target);
        const files = info.isDirectory()
          ? (await fg('**/*', { cwd: target, onlyFiles: true, dot: true, ignore: IGNORE })).map(
              (file) => path.join(target, file)
            )
          : [target];
        const matches: Array<{ path: string; line: number; text: string }> = [];
        for (const abs of files) {
          const rel = toPosix(path.relative(base, abs));
          let content: string;
          try {
            content = await readFile(abs, 'utf8');
          } catch {
            continue; // 二进制或不可读文件直接跳过
          }
          content.split('\n').forEach((text, i) => {
            if (re.test(text)) matches.push({ path: rel, line: i + 1, text });
          });
        }
        return { matches };
      },
    },
    glob: {
      name: 'glob',
      description: 'List workspace files matching a glob pattern (forward-slash separated)',
      schema: globSchema,
      requiresPermission: false,
      present(input, output) {
        const view = searchView('glob', input, output);
        return view ? [view] : undefined;
      },
      async execute(input) {
        const { pattern } = globSchema.parse(input);
        // glob 模式含通配段（如 **），不能 realpath，只做词法校验；结果由 fast-glob 以 cwd=root 产出，天然在 root 内。
        ensureWithinLexical(root, pattern);
        const files = await fg(toPosix(pattern), {
          cwd: root,
          onlyFiles: true,
          dot: true,
          ignore: IGNORE,
        });
        return { files: files.map(toPosix) };
      },
    },
  };
}
