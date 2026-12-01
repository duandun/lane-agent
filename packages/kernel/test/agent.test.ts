import { describe, expect, it } from 'vitest';
import { mkdtemp, mkdir, readFile, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { makeFileTools } from '../src/tools';
import { buildAgentTools } from '../src/agent';

describe('makeFileTools', () => {
  it('read/write/grep/glob 拒绝越界路径与绝对路径', async () => {
    const root = await mkdtemp(join(tmpdir(), 'lane-'));
    const outside = join(tmpdir(), 'outside-' + Date.now());
    const tools = makeFileTools(root);
    await expect(tools.read.execute({ path: join('..', 'x') })).rejects.toThrow(/越界/);
    await expect(tools.write.execute({ path: outside, content: 'a' })).rejects.toThrow(/越界/);
    await expect(tools.grep.execute({ pattern: 'x', path: join('..', 'x') })).rejects.toThrow(
      /越界/
    );
    await expect(tools.glob.execute({ pattern: join('..', '*') })).rejects.toThrow(/越界/);
  });

  it('read 免审批，write/bash 需审批', () => {
    const tools = makeFileTools('/tmp/w');
    expect(tools.read.requiresPermission).toBe(false);
    expect(tools.grep.requiresPermission).toBe(false);
    expect(tools.glob.requiresPermission).toBe(false);
    expect(tools.write.requiresPermission).toBe(true);
    expect(tools.bash.requiresPermission).toBe(true);
  });

  // Windows 无权限时 fs.symlink 会失败，跳过（macOS/Linux 正常）。
  it.skipIf(process.platform === 'win32')('软链接指向根外时 read/write 抛越界', async () => {
    const root = await mkdtemp(join(tmpdir(), 'lane-'));
    const external = await mkdtemp(join(tmpdir(), 'outside-'));
    await symlink(external, join(root, 'link'), 'dir');
    await writeFile(join(external, 'secret.txt'), 'secret');
    const tools = makeFileTools(root);
    await expect(tools.read.execute({ path: join('link', 'secret.txt') })).rejects.toThrow(/越界/);
    await expect(
      tools.write.execute({ path: join('link', 'out.txt'), content: 'x' })
    ).rejects.toThrow(/越界/);
  });

  it('glob 支持递归通配符 ** 并命中嵌套文件', async () => {
    const root = await mkdtemp(join(tmpdir(), 'lane-'));
    const tools = makeFileTools(root);
    await mkdir(join(root, 'a'), { recursive: true });
    await writeFile(join(root, 'a', 'b.txt'), 'x');
    const glob = (await tools.glob.execute({ pattern: '**/*.txt' })) as { files: string[] };
    expect(glob.files).toContain('a/b.txt');
  });

  it('bash 在 root 内执行，grep/glob 命中真实结果', async () => {
    const root = await mkdtemp(join(tmpdir(), 'lane-'));
    const tools = makeFileTools(root);
    await tools.write.execute({ path: 'a.txt', content: 'hello world' });
    // 用相对路径读文件，验证 bash 的 cwd 确实是 root（避免 /var 与 /private/var 的符号链接差异）
    const bash = (await tools.bash.execute({ command: 'cat a.txt' })) as {
      stdout: string;
    };
    expect(bash.stdout.trim()).toBe('hello world');
    const grep = (await tools.grep.execute({ pattern: 'hello', path: '.' })) as {
      matches: unknown[];
    };
    expect(grep.matches.length).toBeGreaterThan(0);
    const glob = (await tools.glob.execute({ pattern: '*.txt' })) as { files: string[] };
    expect(glob.files).toContain('a.txt');
  });
});

describe('buildAgentTools', () => {
  it('包成 AI SDK 工具且去掉审批桥', () => {
    const tools = buildAgentTools(makeFileTools('/tmp/w'));
    expect(tools.read).toBeDefined();
    expect(tools.write).toBeDefined();
    // 审批由 agent 的 toolApproval 配置，工具本身不再带权限闭包。
    expect((tools.write as { execute: unknown }).execute).toBeTypeOf('function');
  });
});
