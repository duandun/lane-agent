import { describe, expect, it } from 'vitest';
import { cp, mkdtemp, mkdir, readFile, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { MockLanguageModelV4 } from 'ai/test';
import { experimental_createSteering, type LanguageModel } from 'ai';
import type { LaneMessage } from '@lane/lane-protocol';
import type { ToolRuntimeContext } from '@lane/lane-plugin';
import { makeFileTools, runShell, type KernelTool } from '../src/tools';
import { buildAgentTools, runChat } from '../src/agent';

describe('runShell', () => {
  it('超时可配置，超时后返回超时文案', async () => {
    const root = await mkdtemp(join(tmpdir(), 'lane-shell-'));
    const result = await runShell('sleep 1', { cwd: root, timeoutMs: 50 });
    expect(result.stderr).toContain('命令超时');
  });
});

describe('makeFileTools', () => {
  it('read/write/edit/grep/glob 拒绝越界路径与绝对路径', async () => {
    const root = await mkdtemp(join(tmpdir(), 'lane-'));
    const outside = join(tmpdir(), 'outside-' + Date.now());
    const tools = makeFileTools(root);
    await expect(tools.read.execute({ path: join('..', 'x') })).rejects.toThrow(/越界/);
    await expect(tools.write.execute({ path: outside, content: 'a' })).rejects.toThrow(/越界/);
    await expect(
      tools.edit.execute({ path: outside, oldString: 'a', newString: 'b' })
    ).rejects.toThrow(/越界/);
    await expect(tools.grep.execute({ pattern: 'x', path: join('..', 'x') })).rejects.toThrow(
      /越界/
    );
    await expect(tools.glob.execute({ pattern: join('..', '*') })).rejects.toThrow(/越界/);
  });

  it('read/grep/glob 免审批，write/edit/bash 需审批', () => {
    const tools = makeFileTools('/tmp/w');
    expect(tools.read.requiresPermission).toBe(false);
    expect(tools.grep.requiresPermission).toBe(false);
    expect(tools.glob.requiresPermission).toBe(false);
    expect(tools.write.requiresPermission).toBe(true);
    expect(tools.edit.requiresPermission).toBe(true);
    expect(tools.bash.requiresPermission).toBe(true);
  });

  it('edit 替换唯一文本，缺失或重复时报错', async () => {
    const root = await mkdtemp(join(tmpdir(), 'lane-'));
    const tools = makeFileTools(root);
    await tools.write.execute({ path: 'a.txt', content: 'hello world\nfoo' });
    await tools.edit.execute({ path: 'a.txt', oldString: 'world', newString: 'Lane' });
    expect(await readFile(join(root, 'a.txt'), 'utf8')).toBe('hello Lane\nfoo');
    await expect(
      tools.edit.execute({ path: 'a.txt', oldString: 'nope', newString: 'x' })
    ).rejects.toThrow(/未找到/);
    await tools.write.execute({ path: 'b.txt', content: 'a a' });
    await expect(
      tools.edit.execute({ path: 'b.txt', oldString: 'a', newString: 'b' })
    ).rejects.toThrow(/多次/);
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

  it('read 截断超大文件，避免把模型请求体撑爆', async () => {
    const root = await mkdtemp(join(tmpdir(), 'lane-'));
    const tools = makeFileTools(root);
    await writeFile(join(root, 'big.html'), 'x'.repeat(120_000));
    const result = (await tools.read.execute({ path: 'big.html' })) as {
      content: string;
      truncated?: boolean;
      totalLength?: number;
    };
    expect(result.content.length).toBe(100_000);
    expect(result.truncated).toBe(true);
    expect(result.totalLength).toBe(120_000);
  });

  it('read 抽取 PDF/Word/Excel 正文', async () => {
    const root = await mkdtemp(join(tmpdir(), 'lane-'));
    const fixtures = fileURLToPath(new URL('./fixtures/', import.meta.url));
    for (const name of ['sample.pdf', 'sample.docx', 'sample.xlsx']) {
      await cp(join(fixtures, name), join(root, name));
    }
    const tools = makeFileTools(root);
    const read = async (path: string) =>
      ((await tools.read.execute({ path })) as { content: string }).content;

    expect(await read('sample.pdf')).toContain('Lane PDF sample');
    expect(await read('sample.docx')).toContain('Hello 文档');
    const sheet = await read('sample.xlsx');
    expect(sheet).toContain('## Sheet1');
    expect(sheet).toContain('苹果\t3');
  });

  it('read 对旧版 .doc/.xls 给出明确报错', async () => {
    const root = await mkdtemp(join(tmpdir(), 'lane-'));
    const tools = makeFileTools(root);
    await expect(tools.read.execute({ path: 'a.doc' })).rejects.toThrow(/另存为 \.docx/);
    await expect(tools.read.execute({ path: 'a.xls' })).rejects.toThrow(/另存为 \.xlsx/);
  });

  it('read 支持 offset/limit 按行分页', async () => {
    const root = await mkdtemp(join(tmpdir(), 'lane-'));
    const tools = makeFileTools(root);
    await writeFile(join(root, 'lines.txt'), '1\n2\n3\n4\n5');

    const page = (await tools.read.execute({ path: 'lines.txt', offset: 2, limit: 2 })) as {
      content: string;
      startLine: number;
      endLine: number;
      totalLines: number;
      hasMore: boolean;
    };
    expect(page).toMatchObject({ content: '2\n3', startLine: 2, endLine: 3, totalLines: 5 });
    expect(page.hasMore).toBe(true);

    const tail = (await tools.read.execute({ path: 'lines.txt', offset: 4 })) as {
      content: string;
      hasMore: boolean;
    };
    expect(tail).toMatchObject({ content: '4\n5', hasMore: false });

    const beyond = (await tools.read.execute({ path: 'lines.txt', offset: 9, limit: 2 })) as {
      content: string;
      hasMore: boolean;
    };
    expect(beyond).toMatchObject({ content: '', hasMore: false });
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
    expect(tools.edit).toBeDefined();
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

describe('runChat 普通文本回复', () => {
  it('模型返回普通文本时不强制 JSON 结构化输出', async () => {
    const root = await mkdtemp(join(tmpdir(), 'lane-plain-'));
    const model = new MockLanguageModelV4({
      provider: 'test',
      modelId: 'm',
      doStream: async () =>
        ({
          stream: new ReadableStream({
            start(c) {
              c.enqueue({ type: 'text-start', id: 't1' });
              c.enqueue({ type: 'text-delta', id: 't1', delta: '你好' });
              c.enqueue({ type: 'text-end', id: 't1' });
              c.enqueue({
                type: 'finish',
                finishReason: { unified: 'stop', raw: 'stop' },
                usage: { inputTokens: { total: 1 }, outputTokens: { total: 2 } },
              });
              c.close();
            },
          }),
        }) as any,
    });
    const run = await runChat({
      scope: { sessionID: 's1', root, tools: makeFileTools(root) },
      model: model as unknown as LanguageModel,
      modelInfo: {
        id: 'm',
        name: 'M',
        provider: 'p',
        capabilities: { input: ['text'] },
        limit: { context: 200_000, output: 50_000 },
        cost: { input: 0, output: 0 },
      },
      messages: [{ id: 'u1', role: 'user', parts: [{ type: 'text', text: '你好' }] }],
      instructions: [],
    });
    for await (const _chunk of run.stream) {
      // 排空流式输出
    }
    const messages = await run.messages;
    const assistant = messages!.find((m) => m.role === 'assistant')!;
    const text = assistant.parts.find((p) => p.type === 'text') as { text: string };
    expect(text.text).toBe('你好');
    expect(assistant.metadata?.output).toBeUndefined();
  });
});

describe('runChat system 提示', () => {
  it('历史里的 system notice 不会作为模型 system 消息发送', async () => {
    const root = await mkdtemp(join(tmpdir(), 'lane-notice-'));
    const model = new MockLanguageModelV4({
      provider: 'test',
      modelId: 'm',
      doStream: async () =>
        ({
          stream: new ReadableStream({
            start(c) {
              c.enqueue({ type: 'text-start', id: 't1' });
              c.enqueue({ type: 'text-delta', id: 't1', delta: '好' });
              c.enqueue({ type: 'text-end', id: 't1' });
              c.enqueue({
                type: 'finish',
                finishReason: { unified: 'stop', raw: 'stop' },
                usage: { inputTokens: { total: 1 }, outputTokens: { total: 1 } },
              });
              c.close();
            },
          }),
        }) as any,
    });
    const run = await runChat({
      scope: { sessionID: 's1', root, tools: makeFileTools(root) },
      model: model as unknown as LanguageModel,
      modelInfo: {
        id: 'm',
        name: 'M',
        provider: 'p',
        capabilities: { input: ['text'] },
        limit: { context: 200_000, output: 50_000 },
        cost: { input: 0, output: 0 },
      },
      messages: [
        { id: 'u1', role: 'user', parts: [{ type: 'text', text: '继续' }] },
        {
          id: 'n1',
          role: 'system',
          metadata: { created: 1, kind: 'notice' },
          parts: [{ type: 'text', text: '已达到单轮上限' }],
        },
      ],
      instructions: [],
    });
    for await (const _chunk of run.stream) {
      // 排空流式输出
    }
    await expect(run.messages).resolves.toBeDefined();
  });
});

describe('runChat 中断恢复', () => {
  it('发送前丢掉没有结果的工具调用，保留同一条消息的文本', async () => {
    const root = await mkdtemp(join(tmpdir(), 'lane-dangling-'));
    let prompt = '';
    const model = new MockLanguageModelV4({
      provider: 'test',
      modelId: 'm',
      doStream: async (params) => {
        prompt = JSON.stringify(params.prompt);
        return {
          stream: new ReadableStream({
            start(c) {
              c.enqueue({ type: 'text-start', id: 't1' });
              c.enqueue({ type: 'text-delta', id: 't1', delta: '好' });
              c.enqueue({ type: 'text-end', id: 't1' });
              c.enqueue({
                type: 'finish',
                finishReason: { unified: 'stop', raw: 'stop' },
                usage: { inputTokens: { total: 1 }, outputTokens: { total: 1 } },
              });
              c.close();
            },
          }),
        } as never;
      },
    });
    const messages = [
      { id: 'u1', role: 'user', parts: [{ type: 'text', text: '读' }] },
      {
        id: 'a1',
        role: 'assistant',
        parts: [
          { type: 'text', text: '先看看' },
          {
            type: 'tool-bash',
            toolCallId: 'orphan-call',
            state: 'input-available',
            input: { command: 'ls' },
          },
        ],
      },
      { id: 'u2', role: 'user', parts: [{ type: 'text', text: '继续' }] },
    ] as unknown as LaneMessage[];
    const run = await runChat({
      scope: { sessionID: 's1', root, tools: makeFileTools(root) },
      model: model as unknown as LanguageModel,
      modelInfo: {
        id: 'm',
        name: 'M',
        provider: 'p',
        capabilities: { input: ['text'] },
        limit: { context: 200_000, output: 50_000 },
        cost: { input: 0, output: 0 },
      },
      messages,
      instructions: [],
    });
    for await (const _chunk of run.stream) {
      // 排空流式输出
    }
    expect(prompt).not.toContain('orphan-call');
    expect(prompt).toContain('先看看');
  });
});

describe('RunScope 传递', () => {
  it('toolResolver 收到 scope 里的运行上下文', async () => {
    const root = await mkdtemp(join(tmpdir(), 'lane-scope-'));
    const model = new MockLanguageModelV4({
      provider: 'test',
      modelId: 'm',
      doStream: async () =>
        ({
          stream: new ReadableStream({
            start(c) {
              c.enqueue({ type: 'text-start', id: 't1' });
              c.enqueue({ type: 'text-delta', id: 't1', delta: 'ok' });
              c.enqueue({ type: 'text-end', id: 't1' });
              c.enqueue({
                type: 'finish',
                finishReason: { unified: 'stop', raw: 'stop' },
                usage: { inputTokens: { total: 1 }, outputTokens: { total: 1 } },
              });
              c.close();
            },
          }),
        }) as any,
    });
    let seen: ToolRuntimeContext | undefined;

    const run = await runChat({
      scope: {
        sessionID: 's1',
        root,
        webSearchKey: 'exa',
        askForm: async () => ({ formID: 'f', cancel: true }),
        toolResolver: (context) => {
          seen = context;
          return {};
        },
      },
      model: model as unknown as LanguageModel,
      modelInfo: {
        id: 'm',
        name: 'M',
        provider: 'p',
        capabilities: { input: ['text'] },
        limit: { context: 200_000, output: 50_000 },
        cost: { input: 0, output: 0 },
      },
      messages: [{ id: 'u1', role: 'user', parts: [{ type: 'text', text: '你好' }] }],
      instructions: [],
    });
    for await (const _chunk of run.stream) {
      // 排空流式输出
    }

    expect(seen).toMatchObject({ root, sessionID: 's1', webSearchKey: 'exa' });
    expect(seen?.deepseekSearchKey).toBeUndefined();
    expect(typeof seen?.askForm).toBe('function');
  });
});

describe('runChat 轮次上限', () => {
  it('达到 step 上限时追加 system 提示并标记 stoppedByLimit', async () => {
    const root = await mkdtemp(join(tmpdir(), 'lane-limit-'));
    await writeFile(join(root, 'a.txt'), 'hi');
    let calls = 0;
    const model = new MockLanguageModelV4({
      provider: 'test',
      modelId: 'm',
      doStream: async () =>
        ({
          stream: new ReadableStream({
            start(c) {
              calls += 1;
              c.enqueue({
                type: 'tool-call',
                toolCallId: `c${calls}`,
                toolName: 'read',
                input: JSON.stringify({ path: 'a.txt' }),
              });
              c.enqueue({
                type: 'finish',
                finishReason: { unified: 'tool-calls', raw: 'tool-calls' },
                usage: { inputTokens: { total: 1 }, outputTokens: { total: 1 } },
              });
              c.close();
            },
          }),
        }) as any,
    });
    const run = await runChat({
      scope: { sessionID: 's1', root, tools: makeFileTools(root) },
      model: model as unknown as LanguageModel,
      modelInfo: {
        id: 'm',
        name: 'M',
        provider: 'p',
        capabilities: { input: ['text'] },
        limit: { context: 200_000, output: 50_000 },
        cost: { input: 0, output: 0 },
      },
      messages: [{ id: 'u1', role: 'user', parts: [{ type: 'text', text: '读' }] }],
      instructions: [],
      maxSteps: 3,
    });
    for await (const _chunk of run.stream) {
      // 排空流式输出
    }
    const messages = await run.messages;
    const assistant = messages!.find((m) => m.role === 'assistant')!;
    const notice = messages!.at(-1)!;
    expect(assistant.metadata?.stoppedByLimit).toBe(true);
    expect(notice.role).toBe('system');
    expect((notice.parts[0] as { text: string }).text).toContain('上限');
  });

  it('未配置 steps 时不限制单轮步数', async () => {
    const root = await mkdtemp(join(tmpdir(), 'lane-unlimited-'));
    await writeFile(join(root, 'a.txt'), 'hi');
    let calls = 0;
    const model = new MockLanguageModelV4({
      provider: 'test',
      modelId: 'm',
      doStream: async () => {
        calls += 1;
        const toolStep = calls <= 30;
        return {
          stream: new ReadableStream({
            start(c) {
              if (toolStep) {
                c.enqueue({
                  type: 'tool-call',
                  toolCallId: `c${calls}`,
                  toolName: 'read',
                  input: JSON.stringify({ path: 'a.txt' }),
                });
                c.enqueue({
                  type: 'finish',
                  finishReason: { unified: 'tool-calls', raw: 'tool-calls' },
                  usage: { inputTokens: { total: 1 }, outputTokens: { total: 1 } },
                });
              } else {
                c.enqueue({ type: 'text-start', id: 't1' });
                c.enqueue({ type: 'text-delta', id: 't1', delta: '好' });
                c.enqueue({ type: 'text-end', id: 't1' });
                c.enqueue({
                  type: 'finish',
                  finishReason: { unified: 'stop', raw: 'stop' },
                  usage: { inputTokens: { total: 1 }, outputTokens: { total: 1 } },
                });
              }
              c.close();
            },
          }),
        } as any;
      },
    });
    const run = await runChat({
      scope: { sessionID: 's1', root, tools: makeFileTools(root) },
      model: model as unknown as LanguageModel,
      modelInfo: {
        id: 'm',
        name: 'M',
        provider: 'p',
        capabilities: { input: ['text'] },
        limit: { context: 200_000, output: 50_000 },
        cost: { input: 0, output: 0 },
      },
      messages: [{ id: 'u1', role: 'user', parts: [{ type: 'text', text: '读' }] }],
      instructions: [],
    });
    for await (const _chunk of run.stream) {
      // 排空流式输出
    }
    const messages = await run.messages;
    const assistant = messages!.find((m) => m.role === 'assistant')!;
    expect(calls).toBe(31);
    expect(assistant.metadata?.stoppedByLimit).toBeUndefined();
    expect(messages!.some((m) => m.role === 'system')).toBe(false);
  }, 30_000);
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
    let maxOut: number | undefined;
    let reasoning: unknown;
    let call = 0;
    const model = new MockLanguageModelV4({
      provider: 'test',
      modelId: 'm',
      doStream: async (params) => {
        prompt = JSON.stringify(params.prompt);
        maxOut = params.maxOutputTokens;
        reasoning = (params.providerOptions as any)?.openaiCompatible?.reasoningEffort;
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
      scope: {
        sessionID: 's1',
        root,
        tools: makeFileTools(root),
        configPaths: ['/data/lane.json', '/work/.lane/lane.json'],
        skillsRoot: '/data/skills',
      },
      model: model as unknown as LanguageModel,
      modelInfo: {
        id: 'm',
        name: 'M',
        provider: 'p',
        capabilities: { input: ['text'] },
        limit: { context: 200_000, output: 50_000 },
        cost: { input: 1, output: 2 },
        reasoningEffort: 'high',
      },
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
    expect(prompt).toContain(
      "You are Lane, a coding assistant running in the user's local workspace"
    );
    expect(prompt).toContain('身份指令');
    expect(prompt).toContain('角色指令');
    expect(prompt).toContain('技能正文');
    expect(maxOut).toBeGreaterThan(0);
    expect(reasoning).toBe('high');
    expect(prompt).toContain('Reasoning effort: high');
    expect(prompt).toContain('/data/lane.json');
    expect(prompt).toContain('/work/.lane/lane.json');
    expect(prompt).toContain('Skills directory: /data/skills');
    expect(prompt).toContain('Workspace root:');
  });
});

describe('runChat 追问注入', () => {
  it('运行前的 steer 进入第一步 prompt、UI stream 和最终消息', async () => {
    const root = await mkdtemp(join(tmpdir(), 'lane-steer-'));
    let prompt = '';
    const model = new MockLanguageModelV4({
      provider: 'test',
      modelId: 'm',
      doStream: async (params) => {
        prompt = JSON.stringify(params.prompt);
        return {
          stream: new ReadableStream({
            start(c) {
              c.enqueue({ type: 'text-start', id: 't1' });
              c.enqueue({ type: 'text-delta', id: 't1', delta: '好的' });
              c.enqueue({ type: 'text-end', id: 't1' });
              c.enqueue({
                type: 'finish',
                finishReason: { unified: 'stop', raw: 'stop' },
                usage: { inputTokens: { total: 1 }, outputTokens: { total: 1 } },
              });
              c.close();
            },
          }),
        } as never;
      },
    });
    const steering = experimental_createSteering();
    void steering.steer('改用 B 方案', { id: 's1' });
    const chunks: Array<{ type: string; id?: string }> = [];
    const run = await runChat({
      scope: { sessionID: 's1', root, tools: makeFileTools(root), steering },
      model: model as unknown as LanguageModel,
      modelInfo: {
        id: 'm',
        name: 'M',
        provider: 'p',
        capabilities: { input: ['text'] },
        limit: { context: 200_000, output: 50_000 },
        cost: { input: 0, output: 0 },
      },
      messages: [{ id: 'u1', role: 'user', parts: [{ type: 'text', text: '你好' }] }],
      instructions: [],
    });
    for await (const chunk of run.stream) {
      chunks.push(chunk as { type: string; id?: string });
    }
    expect(prompt).toContain('改用 B 方案');
    expect(chunks.some((chunk) => chunk.type === 'steering-message' && chunk.id === 's1')).toBe(
      true
    );
    const messages = await run.messages;
    const assistant = messages!.find((message) => message.role === 'assistant')!;
    expect(
      assistant.parts.some(
        (part) => part.type === 'steering-message' && (part as { id?: string }).id === 's1'
      )
    ).toBe(true);
  });
});

describe('runChat endsTurn 工具', () => {
  it('调用后结束本轮，不再让模型生成收尾文本', async () => {
    const root = await mkdtemp(join(tmpdir(), 'lane-ends-'));
    let calls = 0;
    const model = new MockLanguageModelV4({
      provider: 'test',
      modelId: 'm',
      doStream: async () => {
        calls += 1;
        return {
          stream: new ReadableStream({
            start(c) {
              if (calls === 1) {
                c.enqueue({
                  type: 'tool-call',
                  toolCallId: 'c1',
                  toolName: 'weather',
                  input: JSON.stringify({ location: '北京' }),
                });
                c.enqueue({
                  type: 'finish',
                  finishReason: { unified: 'tool-calls', raw: 'tool-calls' },
                  usage: { inputTokens: { total: 1 }, outputTokens: { total: 1 } },
                });
              } else {
                c.enqueue({ type: 'text-start', id: 't1' });
                c.enqueue({ type: 'text-delta', id: 't1', delta: '北京晴' });
                c.enqueue({ type: 'text-end', id: 't1' });
                c.enqueue({
                  type: 'finish',
                  finishReason: { unified: 'stop', raw: 'stop' },
                  usage: { inputTokens: { total: 1 }, outputTokens: { total: 1 } },
                });
              }
              c.close();
            },
          }),
        } as never;
      },
    });
    const weather: KernelTool = {
      name: 'weather',
      description: '天气',
      schema: z.object({ location: z.string() }),
      requiresPermission: false,
      endsTurn: true,
      execute: async () => ({ temperature: 1 }),
    };
    const run = await runChat({
      scope: { sessionID: 's1', root, tools: { ...makeFileTools(root), weather } },
      model: model as unknown as LanguageModel,
      modelInfo: {
        id: 'm',
        name: 'M',
        provider: 'p',
        capabilities: { input: ['text'] },
        limit: { context: 200_000, output: 50_000 },
        cost: { input: 0, output: 0 },
      },
      messages: [{ id: 'u1', role: 'user', parts: [{ type: 'text', text: '北京天气' }] }],
      instructions: [],
    });
    for await (const _chunk of run.stream) {
      // 排空流式输出
    }

    expect(calls).toBe(1);
    const assistant = (await run.messages)!.find((message) => message.role === 'assistant')!;
    expect(assistant.parts.some((part) => part.type === 'tool-weather')).toBe(true);
    expect(assistant.parts.some((part) => part.type === 'text')).toBe(false);
    expect(assistant.metadata?.steps).toHaveLength(1);
  });
});
