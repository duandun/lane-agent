import { describe, expect, it } from 'vitest';
import { mkdtemp, mkdir, readFile, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MockLanguageModelV4 } from 'ai/test';
import { makeFileTools } from '../src/tools';
import { runTurn, type RunTurnInput } from '../src/agent';
import { EVENT, type LaneEvent, type PermissionRequest } from '@lane/lane-protocol';

// runTurn 改为回调发射后，用数组收集事件（等价于旧 for await 消费）。
async function run(input: Omit<RunTurnInput, 'onEvent'>): Promise<LaneEvent[]> {
  const events: LaneEvent[] = [];
  await runTurn({ ...input, onEvent: (e) => events.push(e) });
  return events;
}

const usage = () => ({ inputTokens: { total: 1 }, outputTokens: { total: 1 } });

// 构造一个 mock 模型：steps[i] 是第 i 次模型调用返回的 v4 stream part 序列。
// 每次调用都补成规范流：delta 前有 start、finish 前有 end，缺失 finish 时按 tool-call 补。
// 用 MockLanguageModelV4 + doStream 返回 ReadableStream；耗尽后复用最后一步。
function mockModel(steps: any[][]): any {
  let i = 0;
  return new MockLanguageModelV4({
    provider: 'test',
    modelId: 'm',
    doStream: async () =>
      ({
        stream: new ReadableStream({
          start(c) {
            const step = steps[Math.min(i++, steps.length - 1)] ?? [];
            const open = new Map<string, 'text' | 'reasoning'>();
            const close = () => {
              for (const [id, kind] of open) c.enqueue({ type: `${kind}-end`, id });
              open.clear();
            };
            for (const p of step) {
              if (p.type === 'finish') close();
              if (p.type === 'text-start') open.set(p.id, 'text');
              if (p.type === 'reasoning-start') open.set(p.id, 'reasoning');
              if ((p.type === 'text-delta' || p.type === 'reasoning-delta') && !open.has(p.id)) {
                const kind = p.type === 'text-delta' ? 'text' : 'reasoning';
                open.set(p.id, kind);
                c.enqueue({ type: `${kind}-start`, id: p.id });
              }
              if (p.type === 'text-end' || p.type === 'reasoning-end') open.delete(p.id);
              c.enqueue(p);
            }
            close();
            if (!step.some((p: any) => p.type === 'finish')) {
              const sawToolCall = step.some((p: any) => p.type === 'tool-call');
              c.enqueue({
                type: 'finish',
                finishReason: {
                  unified: sawToolCall ? 'tool-calls' : 'stop',
                  raw: undefined,
                },
                usage: usage(),
              });
            }
            c.close();
          },
        }),
      }) as any,
  });
}

// v4 part 辅助：tool-call 的 input 必须是 JSON 字符串，finish 带 usage 与对象形 finishReason。
const toolCall = (toolName: string, input: unknown, id = 'c1') => ({
  type: 'tool-call',
  toolCallId: id,
  toolName,
  input: JSON.stringify(input),
});
const textDelta = (delta: string, id = 't1') => ({ type: 'text-delta', id, delta });
const finish = () => ({
  type: 'finish',
  finishReason: { unified: 'stop', raw: 'stop' },
  usage: usage(),
});
// 结构化输出下模型的最终回复必须是符合 AgentOutput 的 JSON 文本。
const jsonReply = (message: string, id = 't1') => ({
  type: 'text-delta',
  id,
  delta: JSON.stringify({ message, filesChanged: [], nextSteps: [] }),
});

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

describe('runTurn', () => {
  it('把工具调用与文本映射为有序 Lane 事件，seq 单调递增', async () => {
    const root = await mkdtemp(join(tmpdir(), 'lane-'));
    const tools = makeFileTools(root);
    const model = mockModel([
      [toolCall('grep', { pattern: 'x', path: '.' }, 'c1')],
      [toolCall('write', { path: 'out.txt', content: 'x' }, 'c2')],
      [jsonReply('ok'), finish()],
    ]);
    const asked: PermissionRequest[] = [];
    const events = await run({
      model,
      system: 's',
      messages: [{ role: 'user', content: 'do it' }],
      tools,
      baseSeq: 5,
      onPermission: async (req) => {
        asked.push(req);
        return 'allow';
      },
    });
    const types = events.map((e) => e.type);
    expect(types).toContain(EVENT.TurnStarted);
    expect(types).toContain(EVENT.ToolStarted);
    expect(types).toContain(EVENT.ToolCalled);
    expect(types).toContain(EVENT.ToolSucceeded);
    expect(types).toContain(EVENT.TextStarted);
    expect(types).toContain(EVENT.TextDelta);
    expect(types).toContain(EVENT.TextEnded);
    expect(types.at(-1)).toBe(EVENT.TurnSucceeded);
    // seq 单调：从 baseSeq=5 起，每个事件 +1
    expect(events.map((e) => e.seq)).toEqual(events.map((_, i) => 5 + i));
    // grep 免审批，write 审批一次
    expect(asked.map((r) => r.toolName)).toEqual(['write']);
  });

  it('结构化输出：text 增量不含 JSON、拼起来等于 message，并返回输出对象', async () => {
    const tools = makeFileTools('/tmp/w');
    const model = mockModel([[jsonReply('完成，改了 2 个文件')]]);
    const events: LaneEvent[] = [];
    const out = await runTurn({
      model,
      system: 's',
      messages: [{ role: 'user', content: 'x' }],
      tools,
      baseSeq: 0,
      onPermission: async () => 'allow',
      onEvent: (e) => events.push(e),
    });
    const deltas = events
      .filter((e) => e.type === EVENT.TextDelta)
      .map((e) => (e.data as any).delta as string);
    expect(deltas.join('')).toBe('完成，改了 2 个文件');
    expect(deltas.every((d) => !d.includes('{"message"'))).toBe(true);
    expect(events.some((e) => e.type === EVENT.TextStarted)).toBe(true);
    expect(events.some((e) => e.type === EVENT.TextEnded)).toBe(true);
    expect(out).toMatchObject({ message: '完成，改了 2 个文件', filesChanged: [] });
  });

  it('onPermission 拒绝时 write 不执行，产出 tool.failed', async () => {
    const root = await mkdtemp(join(tmpdir(), 'lane-'));
    const tools = makeFileTools(root);
    const model = mockModel([
      [toolCall('write', { path: 'out.txt', content: 'x' }, 'c1')],
      [finish()],
    ]);
    const events = await run({
      model,
      system: 's',
      messages: [{ role: 'user', content: 'do' }],
      tools,
      baseSeq: 0,
      onPermission: async () => 'deny',
    });
    const failed = events.find((e) => e.type === EVENT.ToolFailed);
    expect(failed).toBeDefined();
    expect(String((failed!.data as any).error)).toContain('拒绝');
    await expect(readFile(join(root, 'out.txt'))).rejects.toThrow();
  });

  it('工具参数不是合法 JSON 时产出 tool.failed，且不执行工具', async () => {
    const root = await mkdtemp(join(tmpdir(), 'lane-'));
    const tools = makeFileTools(root);
    const model = mockModel([
      [{ type: 'tool-call', toolCallId: 'c1', toolName: 'write', input: '{not json' }],
      [finish()],
    ]);
    const asked: PermissionRequest[] = [];
    const events = await run({
      model,
      system: 's',
      messages: [{ role: 'user', content: 'do' }],
      tools,
      baseSeq: 0,
      onPermission: async (req) => {
        asked.push(req);
        return 'allow';
      },
    });
    const failed = events.filter((e) => e.type === EVENT.ToolFailed);
    expect(failed).toHaveLength(1);
    expect(String((failed[0].data as any).error)).toContain('JSON');
    expect((failed[0].data as any).retryable).toBe(false);
    // 参数没解析出来，审批与工具执行都不应发生
    expect(asked).toEqual([]);
    expect(events.some((e) => e.type === EVENT.ToolSucceeded)).toBe(false);
    await expect(readFile(join(root, 'out.txt'))).rejects.toThrow();
  });

  it('abort 时产出 turn.interrupted', async () => {
    const tools = makeFileTools('/tmp/w');
    const ac = new AbortController();
    const model = mockModel([[textDelta('partial')]]);
    const events: LaneEvent[] = [];
    const pending = runTurn({
      model,
      system: 's',
      messages: [{ role: 'user', content: 'x' }],
      tools,
      baseSeq: 0,
      onPermission: async () => 'allow',
      abortSignal: ac.signal,
      onEvent: (e) => events.push(e),
    });
    ac.abort();
    await pending;
    expect(events.at(-1)?.type).toBe(EVENT.TurnInterrupted);
  });
});
