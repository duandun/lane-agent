import { describe, expect, it } from 'vitest';
import { mkdtemp, mkdir, readFile, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MockLanguageModelV4 } from 'ai/test';
import type { LanguageModel } from 'ai';
import { makeFileTools, type KernelTool } from '../src/tools';
import { buildAgentTools, runChat, SYSTEM } from '../src/agent';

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

  it('把 toolCallId / abortSignal 透传给内核工具', async () => {
    let seen: unknown;
    const fake: KernelTool = {
      name: 'fake',
      description: '测试',
      schema: (await import('zod')).z.object({}),
      requiresPermission: false,
      execute: async (_input, ctx) => {
        seen = ctx;
        return { ok: true };
      },
    };
    const tools = buildAgentTools({ fake });
    const signal = new AbortController().signal;
    await (tools as any).fake.execute({}, { toolCallId: 'c1', abortSignal: signal });
    expect(seen).toEqual({ toolCallId: 'c1', abortSignal: signal });
  });
});

describe('runChat step 元数据', () => {
  const usage = () => ({ inputTokens: { total: 2 }, outputTokens: { total: 3 } });
  const json = (message: string, id = 't1') => ({
    type: 'text-delta',
    id,
    delta: JSON.stringify({ message, filesChanged: [], nextSteps: [] }),
  });

  it('收集两步、firstToken、instructions，并流式下发 metadata', async () => {
    const root = await mkdtemp(join(tmpdir(), 'lane-steps-'));
    await writeFile(join(root, 'a.txt'), 'hello');
    let prompt = '';
    let call = 0;
    const model = new MockLanguageModelV4({
      provider: 'test',
      modelId: 'm',
      doStream: async (params) => {
        prompt = JSON.stringify(params.prompt);
        const step = call++;
        return {
          stream: new ReadableStream({
            start(c) {
              if (step === 0) {
                c.enqueue({
                  type: 'tool-call',
                  toolCallId: 'c1',
                  toolName: 'read',
                  input: JSON.stringify({ path: 'a.txt' }),
                });
                c.enqueue({
                  type: 'finish',
                  finishReason: { unified: 'tool-calls', raw: 'tool-calls' },
                  usage: usage(),
                });
              } else {
                c.enqueue({ type: 'text-start', id: 't1' });
                c.enqueue({ type: 'text-delta', id: 't1', delta: json('完成').delta });
                c.enqueue({ type: 'text-end', id: 't1' });
                c.enqueue({
                  type: 'finish',
                  finishReason: { unified: 'stop', raw: 'stop' },
                  usage: usage(),
                });
              }
              c.close();
            },
          }),
        } as any;
      },
    });

    const run = await runChat({
      sessionID: 's1',
      model: model as unknown as LanguageModel,
      modelRef: { providerID: 'p', id: 'm' },
      modelInfo: {
        id: 'm',
        name: 'M',
        provider: 'p',
        capabilities: { input: ['text'] },
        limit: { context: 200_000, output: 50_000 },
        cost: { input: 1, output: 2 },
      },
      root,
      messages: [{ id: 'u1', role: 'user', parts: [{ type: 'text', text: '读' }] }],
      instructions: ['身份指令', '角色指令', '技能正文'],
      agentID: 'build',
      context: ['system', 'identity', 'agent:build', 'skill:demo'],
    });

    const chunks: any[] = [];
    for await (const chunk of run.stream) chunks.push(chunk);
    const messages = await run.messages;
    const assistant = messages!.find((message) => message.role === 'assistant')!;
    const meta = assistant.metadata as any;

    expect(meta.steps).toHaveLength(2);
    expect(meta.steps[0]).toMatchObject({
      index: 0,
      finish: 'tool-calls',
      tokens: { input: 2, output: 3, total: 5 },
    });
    expect(meta.steps[0].started).toBeTypeOf('number');
    expect(meta.steps[0].ended).toBeTypeOf('number');
    expect(meta.steps[0].firstToken).toBeUndefined();
    expect(meta.steps[1].firstToken).toBeTypeOf('number');
    expect(meta.steps[0].cost).toBeCloseTo((2 / 1e6) * 1 + (3 / 1e6) * 2);
    expect(meta.model).toEqual({ providerID: 'p', id: 'm' });
    expect(meta.agent).toBe('build');
    expect(meta.context).toEqual(['system', 'identity', 'agent:build', 'skill:demo']);
    expect(meta.created).toBeTypeOf('number');

    expect(
      chunks.some(
        (chunk) =>
          (chunk.type === 'start' || chunk.type === 'finish') &&
          Array.isArray(chunk.messageMetadata?.steps)
      )
    ).toBe(true);
    // prompt 是 JSON.stringify 后的字符串，SYSTEM 里的引号会被转义。
    expect(prompt).toContain(JSON.stringify(SYSTEM).slice(1, -1));
    // DeepSeek 的 json_object 模式要求 prompt 里出现 json，否则 400。
    expect(SYSTEM.toLowerCase()).toContain('json');
    expect(prompt).toContain('身份指令');
    expect(prompt).toContain('角色指令');
    expect(prompt).toContain('技能正文');
  });
});
