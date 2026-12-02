import { spawn } from 'node:child_process';
import { readFile, realpath, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import fg from 'fast-glob';
import { z } from 'zod';

/** 工具执行上下文：表单工具需要 toolCallId，长任务需要 abortSignal。 */
export type ToolContext = { toolCallId?: string; abortSignal?: AbortSignal };

/** 工具统一形状：schema 供模型生成参数，execute 接收已解析的参数。 */
export type KernelTool = {
  name: string;
  description: string;
  schema: z.ZodType;
  requiresPermission: boolean;
  execute(input: unknown, ctx?: ToolContext): Promise<unknown>;
};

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

function spawnShell(file: string, args: string[], cwd: string): Promise<ShellResult> {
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
      stderr += '\n命令超时（10s）';
      child.kill();
    }, 10_000);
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

/** 10s 超时的命令执行；Windows 优先 pwsh，缺失时回退 cmd。 */
export async function runShell(
  command: string,
  opts: { cwd: string }
): Promise<{ code: number; stdout: string; stderr: string }> {
  const run = async (): Promise<ShellResult> => {
    if (process.platform !== 'win32') {
      return spawnShell('sh', ['-c', command], opts.cwd);
    }
    const pwsh = await spawnShell('pwsh', ['-NoProfile', '-Command', command], opts.cwd);
    if (!pwsh.missing) return pwsh;
    return spawnShell('cmd', ['/d', '/s', '/c', command], opts.cwd);
  };
  const { code, stdout, stderr } = await run();
  return { code, stdout, stderr };
}

const toPosix = (p: string) => p.split(path.sep).join('/');
const IGNORE = ['**/node_modules/**', '**/.git/**'];

const readSchema = z.object({ path: z.string() });
const writeSchema = z.object({ path: z.string(), content: z.string() });
const bashSchema = z.object({ command: z.string() });
const grepSchema = z.object({ pattern: z.string(), path: z.string().optional() });
const globSchema = z.object({ pattern: z.string() });

/** 工作区文件工具；read/grep/glob 只读免审批，write/bash 需审批。 */
export function makeFileTools(
  root: string
): Record<'read' | 'write' | 'bash' | 'grep' | 'glob', KernelTool> {
  return {
    read: {
      name: 'read',
      description: '读取工作区内某个文本文件的内容',
      schema: readSchema,
      requiresPermission: false,
      async execute(input) {
        const { path: p } = readSchema.parse(input);
        const content = await readFile(await resolveWithin(root, p), 'utf8');
        return { path: p, content };
      },
    },
    write: {
      name: 'write',
      description: '把内容写入工作区内的文件（覆盖）',
      schema: writeSchema,
      requiresPermission: true,
      async execute(input) {
        const { path: p, content } = writeSchema.parse(input);
        await writeFile(await resolveWithin(root, p), content, 'utf8');
        return { path: p };
      },
    },
    bash: {
      name: 'bash',
      description: '在工作区根目录执行 shell 命令',
      schema: bashSchema,
      requiresPermission: true,
      async execute(input) {
        const { command } = bashSchema.parse(input);
        return runShell(command, { cwd: root });
      },
    },
    grep: {
      name: 'grep',
      description: '按正则逐行搜索工作区文件，返回命中的文件、行号与文本',
      schema: grepSchema,
      requiresPermission: false,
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
      description: '按 glob 模式列出工作区内的文件（正斜杠分隔）',
      schema: globSchema,
      requiresPermission: false,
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
