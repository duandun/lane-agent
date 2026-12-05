import { afterEach, describe, expect, it } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdir, mkdtemp, readFile, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MockLanguageModelV4 } from 'ai/test';
import { APICallError } from 'ai';
import { z } from 'zod';
import type { LanePlugin } from '@lane/lane-plugin';
import { createLaneServer, issueToken } from '../src/server';
import { uiMessageSchema } from '@lane/lane-protocol';

/** 测试用模型适配器插件：让聊天走正常 adapter 解析路径。 */
function modelAdapterPlugin(create: (entry: any) => unknown): LanePlugin {
  return {
    manifest: {
      id: 'test.model.adapter',
      version: '0.1.0',
      apiVersion: '1',
      kinds: ['model'],
      permissions: [],
    },
    setup(ctx) {
      ctx.models.register({
        id: 'test-adapter',
        supports: () => true,
        create: (entry) => create(entry) as any,
      });
    },
  };
}

async function start(
  model: unknown,
  ttlMs = 60_000,
  extra: {
    agents?: Record<string, unknown>;
    model?: string;
    modelID?: string;
    factory?: ((entry: any) => unknown) | null;
    limit?: { context: number; output: number };
    summarize?: (input: { model: any; prompt: string; signal?: AbortSignal }) => Promise<string>;
    cors?: string[];
    defaultLocation?: string;
    dev?: boolean;
    plugins?: LanePlugin[];
  } = {}
) {
  const root = await mkdtemp(join(tmpdir(), 'lane-'));
  const configPath = join(root, 'lane.json');
  await writeFile(
    configPath,
    JSON.stringify({
      providers: {
        test: {
          package: 'openai-compatible',
          settings: { baseURL: 'http://test', apiKey: 'k' },
          models: {
            m: {
              name: 'Mock',
              ...(extra.modelID ? { modelID: extra.modelID } : {}),
              ...(extra.limit ? { limit: extra.limit } : {}),
            },
          },
        },
      },
      model: extra.model ?? 'test/m',
      ...(extra.agents ? { agents: extra.agents } : {}),
    })
  );
  const { token } = issueToken(ttlMs);
  const app = await createLaneServer({
    token,
    databasePath: join(root, 'kernel.db'),
    configPath,
    defaultLocation: extra.defaultLocation ?? root,
    plugins: [
      modelAdapterPlugin((extra.factory ?? (() => model)) as any),
      ...(extra.plugins ?? []),
    ],
    skillsRoot: join(root, 'skills'),
    ...(extra.summarize ? { summarize: extra.summarize } : {}),
    ...(extra.cors ? { cors: extra.cors } : {}),
    ...(extra.dev ? { dev: true } : {}),
  });
  const server = app.listen(0);
  servers.push(server);
  await new Promise((r) => server.once('listening', r));
  const port = (server.address() as AddressInfo).port;
  return { server, root, configPath, token, baseUrl: `http://127.0.0.1:${port}` };
}

const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

const servers: Server[] = [];

afterEach(async () => {
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise<void>((resolve) => {
          server.closeAllConnections();
          server.close(() => resolve());
        })
    )
  );
});

// 构造规范 v4 流：每个 step 的 delta 前补 start、finish 前补 end，缺失 finish 时按 tool-call 补。
// steps[i] 是第 i 次模型调用的 part 序列，耗尽后复用最后一步。
const usage = () => ({ inputTokens: { total: 1 }, outputTokens: { total: 1 } });

function buildMock(steps: any[][]): MockLanguageModelV4 {
  let i = 0;
  return new MockLanguageModelV4({
    provider: 'test',
    modelId: 'm',
    doStream: async () => {
      return {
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
                finishReason: { unified: sawToolCall ? 'tool-calls' : 'stop', raw: undefined },
                usage: usage(),
              });
            }
            c.close();
          },
        }),
      } as any;
    },
  });
}

const mockModel = (steps: any[][]): MockLanguageModelV4 => buildMock(steps);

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
const jsonReply = (message: string, id = 't1') => ({
  type: 'text-delta',
  id,
  delta: message,
});

async function createSession(baseUrl: string, token: string): Promise<{ id: string }> {
  const res = await fetch(`${baseUrl}/v1/sessions`, {
    method: 'POST',
    headers: auth(token),
    body: '{}',
  });
  return res.json();
}

async function getMessages(baseUrl: string, token: string, id: string): Promise<any[]> {
  const res = await fetch(`${baseUrl}/v1/sessions/${id}/messages`, { headers: auth(token) });
  return (await res.json()).data;
}

async function waitForMessages(
  baseUrl: string,
  token: string,
  id: string,
  pred: (list: any[]) => boolean,
  timeoutMs = 3000
): Promise<any[]> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const list = await getMessages(baseUrl, token, id);
    if (pred(list)) return list;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error('等待消息超时');
}

async function chat(
  baseUrl: string,
  token: string,
  sessionId: string,
  messages: unknown[]
): Promise<{ status: number; body: string; chunks: any[] }> {
  const res = await fetch(`${baseUrl}/v1/chat`, {
    method: 'POST',
    headers: { ...auth(token), 'content-type': 'application/json' },
    body: JSON.stringify({ sessionID: sessionId, messages }),
  });
  const body = await res.text();
  const chunks = body
    .split('\n')
    .filter((line) => line.startsWith('data: ') && !line.includes('[DONE]'))
    .map((line) => JSON.parse(line.slice(6)));
  return { status: res.status, body, chunks };
}

const userMsg = (text: string) => ({
  id: 'u1',
  role: 'user',
  parts: [{ type: 'text', text }],
});

describe('鉴权', () => {
  it('无 token 与错 token 都返回 401，body 是 auth 分类', async () => {
    const { baseUrl } = await start(mockModel([[textDelta('ok'), finish()]]));
    const noAuth = await fetch(`${baseUrl}/v1/sessions`);
    expect(noAuth.status).toBe(401);
    expect(await noAuth.json()).toMatchObject({ code: 'auth', retryable: false });
    const bad = await fetch(`${baseUrl}/v1/sessions`, { headers: auth('wrong') });
    expect(bad.status).toBe(401);
  });

  it('过期 token 返回 401 auth', async () => {
    const { baseUrl, token } = await start(mockModel([[textDelta('ok'), finish()]]), 20);
    await new Promise((r) => setTimeout(r, 30));
    const res = await fetch(`${baseUrl}/v1/health`, { headers: auth(token) });
    expect(res.status).toBe(401);
    expect(await res.json()).toMatchObject({ code: 'auth', retryable: false });
  });
});

describe('/v1/info', () => {
  it('返回 defaultLocation、platform、arch', async () => {
    const { baseUrl, token, root } = await start(mockModel([[jsonReply('好')]]));
    const res = await fetch(`${baseUrl}/v1/info`, { headers: auth(token) });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      cwd: root,
      platform: process.platform,
      arch: process.arch,
    });
  });

  it('defaultLocation 是文件系统根目录时 cwd 为空串', async () => {
    const { baseUrl, token } = await start(mockModel([[jsonReply('好')]]), 60_000, {
      defaultLocation: '/',
    });
    const info = await (await fetch(`${baseUrl}/v1/info`, { headers: auth(token) })).json();
    expect(info.cwd).toBe('');
  });
});

describe('会话', () => {
  it('health / models / 列表 / 详情 / rename / interrupt 可用', async () => {
    const { baseUrl, token } = await start(mockModel([[textDelta('ok'), finish()]]));
    const headers = auth(token);
    const health = await (await fetch(`${baseUrl}/v1/health`, { headers })).json();
    expect(Array.isArray(health.capabilities)).toBe(true);
    const models = await (await fetch(`${baseUrl}/v1/models`, { headers })).json();
    expect(models.data.length).toBeGreaterThan(0);

    const session = await createSession(baseUrl, token);
    const list = await (await fetch(`${baseUrl}/v1/sessions`, { headers })).json();
    expect(list.data.map((s: any) => s.id)).toContain(session.id);
    const renamed = await (
      await fetch(`${baseUrl}/v1/sessions/${session.id}`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ title: '改个名' }),
      })
    ).json();
    expect(renamed.title).toBe('改个名');
    const detail = await (await fetch(`${baseUrl}/v1/sessions/${session.id}`, { headers })).json();
    expect(detail.title).toBe('改个名');
    const interrupted = await fetch(`${baseUrl}/v1/sessions/${session.id}/interrupt`, {
      method: 'POST',
      headers,
    });
    expect(interrupted.status).toBe(200);

    const missing = await fetch(`${baseUrl}/v1/sessions/nope`, { headers });
    expect(missing.status).toBe(404);
    expect(await missing.json()).toMatchObject({ code: 'not-found' });
  });
});

describe('旧路由', () => {
  it('/prompt、/events、/permissions 返回 404', async () => {
    const { baseUrl, token } = await start(mockModel([[textDelta('ok'), finish()]]));
    const session = await createSession(baseUrl, token);
    const headers = auth(token);
    const p = await fetch(`${baseUrl}/v1/sessions/${session.id}/prompt`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ text: 'x' }),
    });
    expect(p.status).toBe(404);
    const e = await fetch(`${baseUrl}/v1/events`, { headers });
    expect(e.status).toBe(404);
    const perm = await fetch(`${baseUrl}/v1/permissions/1`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ decision: 'allow' }),
    });
    expect(perm.status).toBe(404);
  });
});

describe('/v1/chat 权限审批', () => {
  it('write 停在 approval-requested 且文件未写', async () => {
    const { baseUrl, token, root } = await start(
      mockModel([[toolCall('write', { path: 'x.txt', content: 'x' })]])
    );
    const session = await createSession(baseUrl, token);
    const res = await chat(baseUrl, token, session.id, [userMsg('write')]);
    expect(res.status).toBe(200);
    expect(res.chunks.some((c) => c.type === 'tool-approval-request')).toBe(true);
    expect(res.body).toContain('[DONE]');
    await expect(readFile(join(root, 'x.txt'))).rejects.toThrow();
  });

  it('补发批准响应后工具执行、文件写入、流结束', async () => {
    const { baseUrl, token, root } = await start(
      mockModel([[toolCall('write', { path: 'x.txt', content: 'x' })], [jsonReply('写入完成')]])
    );
    const session = await createSession(baseUrl, token);
    await chat(baseUrl, token, session.id, [userMsg('write')]);

    const list = await waitForMessages(baseUrl, token, session.id, (msgs) =>
      msgs.some(
        (m) => m.role === 'assistant' && m.parts?.some((p: any) => p.state === 'approval-requested')
      )
    );
    const assistant = list.find((m) => m.role === 'assistant');
    const part = assistant.parts.find((p: any) => p.state === 'approval-requested');
    part.state = 'approval-responded';
    part.approval = { ...part.approval, approved: true };

    const res = await chat(baseUrl, token, session.id, [userMsg('write'), assistant]);
    expect(res.status).toBe(200);
    expect(res.body).toContain('[DONE]');
    await expect(readFile(join(root, 'x.txt'), 'utf8')).resolves.toBe('x');
  });

  it('拒绝后不写文件并返回拒绝输出', async () => {
    const { baseUrl, token, root } = await start(
      mockModel([[toolCall('write', { path: 'x.txt', content: 'x' })], [jsonReply('已拒绝')]])
    );
    const session = await createSession(baseUrl, token);
    await chat(baseUrl, token, session.id, [userMsg('write')]);

    const list = await waitForMessages(baseUrl, token, session.id, (msgs) =>
      msgs.some(
        (m) => m.role === 'assistant' && m.parts?.some((p: any) => p.state === 'approval-requested')
      )
    );
    const assistant = list.find((m) => m.role === 'assistant');
    const part = assistant.parts.find((p: any) => p.state === 'approval-requested');
    part.state = 'approval-responded';
    part.approval = { ...part.approval, approved: false };

    const res = await chat(baseUrl, token, session.id, [userMsg('write'), assistant]);
    expect(res.status).toBe(200);
    expect(res.body).toContain('已拒绝');
    await expect(readFile(join(root, 'x.txt'))).rejects.toThrow();
  });
});

describe('/v1/chat 错误分类', () => {
  it('非 API 的流错误 → 流干净结束、metadata.error 归内部、不回传堆栈', async () => {
    const boom = new MockLanguageModelV4({
      provider: 'test',
      modelId: 'm',
      doStream: async () => {
        throw new Error('secret stack trace');
      },
    });
    const { baseUrl, token } = await start(boom);
    const session = await createSession(baseUrl, token);
    const res = await chat(baseUrl, token, session.id, [userMsg('x')]);
    // 流干净结束（SSE 以 [DONE] 收尾），不是 500 JSON
    expect(res.status).toBe(200);
    expect(res.body).toContain('[DONE]');
    // 流里有一个脱敏后的 error chunk（默认文案），且原始错误文本不出现在响应体
    expect(res.chunks.some((c) => c.type === 'error')).toBe(true);
    expect(res.body).not.toContain('secret stack trace');

    const list = await waitForMessages(baseUrl, token, session.id, (msgs) =>
      msgs.some((m) => m.role === 'assistant' && m.metadata?.error)
    );
    const assistant = list.find((m) => m.role === 'assistant');
    expect(assistant.metadata.error).toMatchObject({ code: 'internal', retryable: false });
    expect(JSON.stringify(assistant.metadata.error)).not.toContain('secret stack trace');
  });

  it('provider API 错误 → metadata.error 归上游、可重试', async () => {
    const boom = new MockLanguageModelV4({
      provider: 'test',
      modelId: 'm',
      doStream: async () => {
        throw new APICallError({
          message: 'secret provider body',
          url: 'http://upstream.test',
          requestBodyValues: {},
          statusCode: 502,
          responseBody: '',
          isRetryable: false,
        });
      },
    });
    const { baseUrl, token } = await start(boom);
    const session = await createSession(baseUrl, token);
    const res = await chat(baseUrl, token, session.id, [userMsg('x')]);
    expect(res.status).toBe(200);
    expect(res.body).not.toContain('secret provider body');

    const list = await waitForMessages(baseUrl, token, session.id, (msgs) =>
      msgs.some((m) => m.role === 'assistant' && m.metadata?.error)
    );
    const assistant = list.find((m) => m.role === 'assistant');
    expect(assistant.metadata.error).toMatchObject({ code: 'upstream', retryable: true });
  });

  it('dev 模式把上游原始错误带进流', async () => {
    const boom = new MockLanguageModelV4({
      provider: 'test',
      modelId: 'm',
      doStream: async () => {
        throw new APICallError({
          message: 'insufficient balance',
          url: 'http://upstream.test',
          requestBodyValues: {},
          statusCode: 402,
          responseBody: '{"error":"Insufficient Balance"}',
          isRetryable: false,
        });
      },
    });
    const { baseUrl, token } = await start(boom, 60_000, { dev: true });
    const session = await createSession(baseUrl, token);
    const res = await chat(baseUrl, token, session.id, [userMsg('x')]);
    expect(res.status).toBe(200);
    expect(res.body).toContain('insufficient balance');
    expect(res.body).toContain('Insufficient Balance');
  });
});

describe('/v1/chat 请求校验', () => {
  it('messages 形状不合法 → 400 invalid-request', async () => {
    const { baseUrl, token } = await start(mockModel([[jsonReply('ok')]]));
    const session = await createSession(baseUrl, token);
    const res = await chat(baseUrl, token, session.id, [
      { id: 1, role: 'user', parts: [{ type: 'text', text: 'x' }] },
    ]);
    expect(res.status).toBe(400);
    expect(JSON.parse(res.body)).toMatchObject({ code: 'invalid-request', retryable: false });
  });
});

describe('/v1/chat 客户端断开', () => {
  it('中途断开 → 流结束、不落失败的 assistant 消息', async () => {
    let abortedSeen = false;
    let markAborted!: () => void;
    const aborted = new Promise<void>(
      (resolve) =>
        (markAborted = () => {
          abortedSeen = true;
          resolve();
        })
    );
    const slow = new MockLanguageModelV4({
      provider: 'test',
      modelId: 'm',
      doStream: async ({ abortSignal }) => {
        abortSignal?.addEventListener('abort', () => markAborted());
        return {
          stream: new ReadableStream({
            start(c) {
              c.enqueue({ type: 'text-start', id: 't1' });
              c.enqueue({ type: 'text-delta', id: 't1', delta: '{"message":"半' });
              // 保持打开，等待服务端 abort。
            },
          }),
        } as any;
      },
    });
    const { baseUrl, token } = await start(slow);
    const session = await createSession(baseUrl, token);
    const res = await fetch(`${baseUrl}/v1/chat`, {
      method: 'POST',
      headers: { ...auth(token), 'content-type': 'application/json' },
      body: JSON.stringify({ sessionID: session.id, messages: [userMsg('hi')] }),
    });
    expect(res.status).toBe(200);

    const reader = res.body!.getReader();
    const decoder = new TextDecoder();
    let text = '';
    while (!text.includes('"type":"text-delta"')) {
      const { done, value } = await reader.read();
      if (done) break;
      text += decoder.decode(value, { stream: true });
    }
    expect(text).toContain('text-delta');
    // 断开前没有原始错误泄露到流里。
    expect(text).not.toContain('error');

    await reader.cancel();
    // 客户端取消后流已结束。
    expect((await reader.read()).done).toBe(true);
    // 服务端 res close → abort；等 abort 传播与 onEnd 收尾。
    await Promise.race([aborted, new Promise((r) => setTimeout(r, 2000))]);
    expect(abortedSeen).toBe(true);
    await new Promise((r) => setTimeout(r, 100));

    // 实际行为：中断时 run.messages 为 undefined，会话只保留客户端历史。
    const list = await getMessages(baseUrl, token, session.id);
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ role: 'user' });
    expect(list.some((m: any) => m.role === 'assistant' || m.metadata?.error)).toBe(false);
  });
});

describe('/v1/chat 增量文本', () => {
  it('多段 message delta 产生多个 text-delta，且拼起来是最终文本', async () => {
    const { baseUrl, token } = await start(
      mockModel([
        [
          { type: 'text-delta', id: 't1', delta: '你' },
          { type: 'text-delta', id: 't1', delta: '好' },
        ],
      ])
    );
    const session = await createSession(baseUrl, token);
    const res = await chat(baseUrl, token, session.id, [userMsg('hi')]);
    expect(res.status).toBe(200);
    expect(res.chunks.some((c) => c.type === 'text-start')).toBe(true);
    expect(res.chunks.some((c) => c.type === 'text-end')).toBe(true);
    // 这里解析的是 SSE 里的 UI message chunk（toUIMessageChunk 输出），字段名是 delta；TextStreamPart 才叫 text。
    const deltas = res.chunks.filter((c) => c.type === 'text-delta').map((c) => c.delta);
    expect(deltas.length).toBeGreaterThan(1);
    expect(deltas.join('')).toBe('你好');
    expect(res.body).not.toContain('{"message"');
  });

  it('消息可重建且符合 uiMessageSchema', async () => {
    const { baseUrl, token } = await start(mockModel([[jsonReply('你好')]]));
    const session = await createSession(baseUrl, token);
    const res = await chat(baseUrl, token, session.id, [userMsg('hi')]);
    expect(res.status).toBe(200);
    expect(res.body).toContain('你好');

    const list = await waitForMessages(baseUrl, token, session.id, (msgs) =>
      msgs.some((m) => m.role === 'assistant')
    );
    expect(list.some((m) => m.role === 'user')).toBe(true);
    const assistant = list.find((m) => m.role === 'assistant');
    expect(assistant.parts.some((p: any) => p.type === 'text' && p.text === '你好')).toBe(true);
    for (const m of list) expect(uiMessageSchema.safeParse(m).success).toBe(true);
  });
});

describe('location 与目录路由', () => {
  it('建会话按 location 归属，列表可按 location 过滤', async () => {
    const { baseUrl, token, root } = await start(mockModel([[jsonReply('好')]]));
    const other = await mkdtemp(join(tmpdir(), 'lane-other-'));
    const created = await (
      await fetch(`${baseUrl}/v1/sessions`, {
        method: 'POST',
        headers: auth(token),
        body: JSON.stringify({ location: other }),
      })
    ).json();
    expect(created.location).toContain('lane-other-');

    const filtered = await (
      await fetch(`${baseUrl}/v1/sessions?location=${encodeURIComponent(other)}`, {
        headers: auth(token),
      })
    ).json();
    expect(filtered.data.map((item: any) => item.id)).toContain(created.id);

    const rootList = await (
      await fetch(`${baseUrl}/v1/sessions?location=${encodeURIComponent(root)}`, {
        headers: auth(token),
      })
    ).json();
    expect(rootList.data.map((item: any) => item.id)).not.toContain(created.id);
  });

  it('非法 location 400 workspace，resolve 软链接返回 realpath', async () => {
    const { baseUrl, token, root } = await start(mockModel([[jsonReply('好')]]));
    const bad = await fetch(`${baseUrl}/v1/sessions`, {
      method: 'POST',
      headers: auth(token),
      body: JSON.stringify({ location: 'relative/path' }),
    });
    expect(bad.status).toBe(400);
    expect(await bad.json()).toMatchObject({ code: 'workspace' });

    const target = await mkdtemp(join(tmpdir(), 'lane-target-'));
    await symlink(target, join(root, 'link'), 'dir');
    const resolved = await (
      await fetch(
        `${baseUrl}/v1/locations/resolve?path=${encodeURIComponent(join(root, 'link'))}`,
        {
          headers: auth(token),
        }
      )
    ).json();
    expect(resolved.location).toContain('lane-target-');
  });

  it('models/agents/skills 返回配置与技能目录内容', async () => {
    const { baseUrl, token, root } = await start(mockModel([[jsonReply('好')]]), 60_000, {
      agents: { build: { description: '默认' } },
    });
    const models = await (await fetch(`${baseUrl}/v1/models`, { headers: auth(token) })).json();
    expect(models.data).toEqual([
      expect.objectContaining({ id: 'm', provider: 'test', name: 'Mock' }),
    ]);
    const agents = await (await fetch(`${baseUrl}/v1/agents`, { headers: auth(token) })).json();
    expect(agents.data).toEqual([expect.objectContaining({ id: 'build', name: 'build' })]);

    await mkdir(join(root, 'skills', 'demo'), { recursive: true });
    await writeFile(
      join(root, 'skills', 'demo', 'SKILL.md'),
      '---\nname: demo\ndescription: 演示\n---\n正文'
    );
    const skills = await (await fetch(`${baseUrl}/v1/skills`, { headers: auth(token) })).json();
    expect(skills.data).toEqual([{ id: 'demo', name: 'demo', description: '演示' }]);
  });

  it('较大的聊天历史不会被默认 100kb 限制拒绝', async () => {
    const { baseUrl, token } = await start(mockModel([[jsonReply('好')]]));
    const session = await createSession(baseUrl, token);
    const res = await chat(baseUrl, token, session.id, [
      { id: 'u1', role: 'user', parts: [{ type: 'text', text: 'x'.repeat(200_000) }] },
    ]);
    expect(res.status).toBe(200);
  });

  it('未知 model 返回 400 invalid-request', async () => {
    const { baseUrl, token } = await start(mockModel([[jsonReply('好')]]));
    const session = await createSession(baseUrl, token);
    const res = await fetch(`${baseUrl}/v1/chat`, {
      method: 'POST',
      headers: { ...auth(token), 'content-type': 'application/json' },
      body: JSON.stringify({
        sessionID: session.id,
        messages: [userMsg('hi')],
        model: { providerID: 'test', id: 'missing' },
      }),
    });
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ code: 'invalid-request' });
  });
});

describe('聊天历史与上下文', () => {
  const chatBody = async (
    baseUrl: string,
    token: string,
    body: Record<string, unknown>
  ): Promise<{ status: number; text: string }> => {
    const res = await fetch(`${baseUrl}/v1/chat`, {
      method: 'POST',
      headers: { ...auth(token), 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    return { status: res.status, text: await res.text() };
  };

  it('分页窗口只带部分历史时，未发送的 assistant 仍保留', async () => {
    const { baseUrl, token } = await start(mockModel([[jsonReply('一')], [jsonReply('二')]]));
    const session = await createSession(baseUrl, token);
    await chat(baseUrl, token, session.id, [userMsg('u1')]);
    const first = await waitForMessages(baseUrl, token, session.id, (msgs) =>
      msgs.some((m) => m.role === 'assistant')
    );
    const assistantID = first.find((m) => m.role === 'assistant').id;

    await chat(baseUrl, token, session.id, [
      userMsg('u1'),
      { id: 'u2', role: 'user', parts: [{ type: 'text', text: '继续' }] },
    ]);
    const list = await waitForMessages(
      baseUrl,
      token,
      session.id,
      (msgs) => msgs.filter((m) => m.role === 'assistant').length >= 2
    );
    expect(list.map((m) => m.id)).toContain(assistantID);
    expect(list.map((m) => m.id)).toContain('u2');
  });

  it('write/edit 的结果生成并持久化文件 diff 视图描述符', async () => {
    const { baseUrl, token } = await start(
      mockModel([
        [toolCall('write', { path: 'v.txt', content: 'a' })],
        [toolCall('edit', { path: 'v.txt', oldString: 'a', newString: 'b' })],
        [jsonReply('好')],
      ])
    );
    const session = await createSession(baseUrl, token);
    const res = await chatBody(baseUrl, token, {
      sessionID: session.id,
      messages: [userMsg('u1')],
      permissionMode: 'workspace',
    });
    expect(res.status).toBe(200);

    const list = await waitForMessages(baseUrl, token, session.id, (msgs) =>
      msgs.some(
        (m) =>
          m.role === 'assistant' &&
          m.parts?.some((p: any) => p.type === 'tool-edit' && p.state === 'output-available')
      )
    );
    const parts = list.flatMap((m) => m.parts ?? []);
    expect(parts.find((p: any) => p.type === 'tool-write')?.toolMetadata?.laneViews).toEqual([
      {
        kind: 'file-diff',
        version: 1,
        props: { path: 'v.txt', oldText: '', newText: 'a' },
      },
    ]);
    expect(parts.find((p: any) => p.type === 'tool-edit')?.toolMetadata?.laneViews).toEqual([
      {
        kind: 'file-diff',
        version: 1,
        props: { path: 'v.txt', oldText: 'a', newText: 'b' },
      },
    ]);
  });

  it('bash 的结果生成并持久化终端视图描述符（含非零退出码）', async () => {
    const { baseUrl, token } = await start(
      mockModel([
        [toolCall('bash', { command: 'echo hi' }, 'c1')],
        [toolCall('bash', { command: 'exit 3' }, 'c2')],
        [jsonReply('好')],
      ])
    );
    const session = await createSession(baseUrl, token);
    const res = await chatBody(baseUrl, token, {
      sessionID: session.id,
      messages: [userMsg('u1')],
      permissionMode: 'full',
    });
    expect(res.status).toBe(200);

    const list = await waitForMessages(baseUrl, token, session.id, (msgs) =>
      msgs.some(
        (m) =>
          m.role === 'assistant' &&
          m.parts?.filter((p: any) => p.type === 'tool-bash' && p.state === 'output-available')
            .length === 2
      )
    );
    const parts = list
      .flatMap((m) => m.parts ?? [])
      .filter((p: any) => p.type === 'tool-bash' && p.state === 'output-available');
    expect(parts[0].toolMetadata?.laneViews).toEqual([
      {
        kind: 'terminal',
        version: 1,
        props: { command: 'echo hi', stdout: 'hi\n', stderr: '', code: 0 },
      },
    ]);
    expect(parts[1].toolMetadata?.laneViews).toEqual([
      {
        kind: 'terminal',
        version: 1,
        props: { command: 'exit 3', stdout: '', stderr: '', code: 3 },
      },
    ]);
  });

  it('grep/glob 的结果生成并持久化搜索视图描述符', async () => {
    const { baseUrl, token, root } = await start(
      mockModel([
        [toolCall('grep', { pattern: 'beta' }, 'g1')],
        [toolCall('glob', { pattern: '*.txt' }, 'g2')],
        [jsonReply('好')],
      ])
    );
    await writeFile(join(root, 's.txt'), 'alpha\nbeta\n');
    const session = await createSession(baseUrl, token);
    const res = await chatBody(baseUrl, token, {
      sessionID: session.id,
      messages: [userMsg('u1')],
    });
    expect(res.status).toBe(200);

    const list = await waitForMessages(baseUrl, token, session.id, (msgs) =>
      msgs.some(
        (m) =>
          m.role === 'assistant' &&
          m.parts?.some((p: any) => p.type === 'tool-glob' && p.state === 'output-available')
      )
    );
    const parts = list.flatMap((m) => m.parts ?? []);
    expect(parts.find((p: any) => p.type === 'tool-grep')?.toolMetadata?.laneViews).toEqual([
      {
        kind: 'search',
        version: 1,
        props: {
          mode: 'grep',
          pattern: 'beta',
          matches: [{ path: 's.txt', line: 2, text: 'beta' }],
          total: 1,
        },
      },
    ]);
    expect(parts.find((p: any) => p.type === 'tool-glob')?.toolMetadata?.laneViews).toEqual([
      {
        kind: 'search',
        version: 1,
        props: { mode: 'glob', pattern: '*.txt', files: ['s.txt'], total: 1 },
      },
    ]);
  });

  it('truncateAfter 删除旧回答，未知 id 返回 400', async () => {
    const { baseUrl, token } = await start(mockModel([[jsonReply('一')], [jsonReply('二')]]));
    const session = await createSession(baseUrl, token);
    await chat(baseUrl, token, session.id, [userMsg('u1')]);
    const first = await waitForMessages(baseUrl, token, session.id, (msgs) =>
      msgs.some((m) => m.role === 'assistant')
    );
    const assistantID = first.find((m) => m.role === 'assistant').id;

    const res = await chatBody(baseUrl, token, {
      sessionID: session.id,
      messages: [userMsg('u1')],
      truncateAfter: 'u1',
    });
    expect(res.status).toBe(200);
    const list = await waitForMessages(
      baseUrl,
      token,
      session.id,
      (msgs) =>
        msgs.filter((m) => m.role === 'assistant').length === 1 &&
        msgs.find((m) => m.role === 'assistant')?.id !== assistantID
    );
    expect(list.find((m) => m.role === 'assistant')?.id).not.toBe(assistantID);

    const bad = await chatBody(baseUrl, token, {
      sessionID: session.id,
      messages: [userMsg('u1')],
      truncateAfter: 'missing',
    });
    expect(bad.status).toBe(400);
  });

  it('agent 与 skills 注入 instructions，未知值 400', async () => {
    const prompts: string[] = [];
    const capture = new MockLanguageModelV4({
      provider: 'test',
      modelId: 'm',
      doStream: async (params) => {
        prompts.push(JSON.stringify(params.prompt));
        return {
          stream: new ReadableStream({
            start(c) {
              c.enqueue({ type: 'text-start', id: 't1' });
              c.enqueue(jsonReply('好'));
              c.enqueue({ type: 'text-end', id: 't1' });
              c.enqueue({
                type: 'finish',
                finishReason: { unified: 'stop', raw: 'stop' },
                usage: usage(),
              });
              c.close();
            },
          }),
        } as any;
      },
    });
    const { baseUrl, token, root } = await start(capture, 60_000, {
      agents: { build: { system: '角色指令' } },
    });
    await mkdir(join(root, 'skills', 'demo'), { recursive: true });
    await writeFile(
      join(root, 'skills', 'demo', 'SKILL.md'),
      '---\nname: demo\ndescription: 演示\n---\n技能正文'
    );
    const session = await createSession(baseUrl, token);
    const res = await chatBody(baseUrl, token, {
      sessionID: session.id,
      messages: [userMsg('u1')],
      agent: 'build',
      skills: ['demo'],
    });
    expect(res.status).toBe(200);
    expect(prompts.at(-1)).toContain('角色指令');
    expect(prompts.at(-1)).toContain('技能正文');

    const badAgent = await chatBody(baseUrl, token, {
      sessionID: session.id,
      messages: [userMsg('u1')],
      agent: 'missing',
    });
    expect(badAgent.status).toBe(400);
    const badSkill = await chatBody(baseUrl, token, {
      sessionID: session.id,
      messages: [userMsg('u1')],
      skills: ['missing'],
    });
    expect(badSkill.status).toBe(400);
  });

  const questions = {
    questions: [
      { question: '选哪个？', header: '方案', options: [{ label: 'A' }, { label: 'B' }] },
    ],
  };

  async function openQuestion(baseUrl: string, token: string, sessionID: string) {
    const res = await fetch(`${baseUrl}/v1/chat`, {
      method: 'POST',
      headers: { ...auth(token), 'content-type': 'application/json' },
      body: JSON.stringify({ sessionID, messages: [userMsg('问')] }),
    });
    const reader = res.body!.getReader();
    const decoder = new TextDecoder();
    let text = '';
    const readUntil = async (pred: (value: string) => boolean) => {
      while (!pred(text)) {
        const { done, value } = await reader.read();
        if (done) break;
        text += decoder.decode(value, { stream: true });
      }
      return text;
    };
    const readAll = async () => {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        text += decoder.decode(value, { stream: true });
      }
      return text;
    };
    return { readUntil, readAll };
  }

  it('question 挂起，回复后流继续；重复回复 409、错误会话 404', async () => {
    const { baseUrl, token } = await start(
      mockModel([[toolCall('question', questions)], [jsonReply('好')]])
    );
    const session = await createSession(baseUrl, token);
    const stream = await openQuestion(baseUrl, token, session.id);
    await stream.readUntil((value) => value.includes('tool-input-available'));

    const reply = await fetch(`${baseUrl}/v1/sessions/${session.id}/forms/c1/reply`, {
      method: 'POST',
      headers: { ...auth(token), 'content-type': 'application/json' },
      body: JSON.stringify({ answer: { q0: 'A' } }),
    });
    expect(reply.status).toBe(200);
    const body = await stream.readAll();
    expect(body).toContain('tool-output-available');
    expect(body).toContain('好');

    const again = await fetch(`${baseUrl}/v1/sessions/${session.id}/forms/c1/reply`, {
      method: 'POST',
      headers: { ...auth(token), 'content-type': 'application/json' },
      body: JSON.stringify({ answer: { q0: 'A' } }),
    });
    expect(again.status).toBe(409);

    const other = await createSession(baseUrl, token);
    const wrong = await fetch(`${baseUrl}/v1/sessions/${other.id}/forms/c1/reply`, {
      method: 'POST',
      headers: { ...auth(token), 'content-type': 'application/json' },
      body: JSON.stringify({ answer: { q0: 'A' } }),
    });
    expect(wrong.status).toBe(404);
  });

  it('取消表单后工具返回取消文案，再次回复 404', async () => {
    const { baseUrl, token } = await start(
      mockModel([[toolCall('question', questions)], [jsonReply('好')]])
    );
    const session = await createSession(baseUrl, token);
    const stream = await openQuestion(baseUrl, token, session.id);
    await stream.readUntil((value) => value.includes('tool-input-available'));

    const cancel = await fetch(`${baseUrl}/v1/sessions/${session.id}/forms/c1/reply`, {
      method: 'POST',
      headers: { ...auth(token), 'content-type': 'application/json' },
      body: JSON.stringify({ cancel: true }),
    });
    expect(cancel.status).toBe(200);
    expect(await stream.readAll()).toContain('用户取消');

    const after = await fetch(`${baseUrl}/v1/sessions/${session.id}/forms/c1/reply`, {
      method: 'POST',
      headers: { ...auth(token), 'content-type': 'application/json' },
      body: JSON.stringify({ cancel: true }),
    });
    expect(after.status).toBe(404);
  });

  it('超过阈值时先压缩，DB 出现 compaction 消息', async () => {
    const many = Array.from({ length: 8 }, (_, i) => ({
      id: `u${i}`,
      role: 'user' as const,
      parts: [{ type: 'text' as const, text: 'x'.repeat(100) }],
    }));
    const { baseUrl, token } = await start(mockModel([[jsonReply('好')]]), 60_000, {
      limit: { context: 1000, output: 100 },
      summarize: async () => '摘要',
    });
    const session = await createSession(baseUrl, token);
    const res = await chat(baseUrl, token, session.id, many);
    expect(res.status).toBe(200);
    const list = await waitForMessages(baseUrl, token, session.id, (msgs) =>
      msgs.some((m) => m.metadata?.kind === 'compaction')
    );
    const compaction = list.find((m) => m.metadata?.kind === 'compaction');
    expect(compaction.role).toBe('system');
    expect(compaction.metadata.compaction).toMatchObject({ reason: 'auto' });
    expect(compaction.parts[0].text).toBe('摘要');
  });

  it('上游超长错误触发一次压缩重试', async () => {
    let calls = 0;
    const model = new MockLanguageModelV4({
      provider: 'test',
      modelId: 'm',
      doStream: async () => {
        if (calls++ === 0) {
          throw new APICallError({
            message: 'context length exceeded',
            url: 'http://upstream.test',
            requestBodyValues: {},
            statusCode: 400,
            responseBody: '',
            isRetryable: false,
          });
        }
        return {
          stream: new ReadableStream({
            start(c) {
              c.enqueue({ type: 'text-start', id: 't1' });
              c.enqueue(jsonReply('重试成功'));
              c.enqueue({ type: 'text-end', id: 't1' });
              c.enqueue({
                type: 'finish',
                finishReason: { unified: 'stop', raw: 'stop' },
                usage: usage(),
              });
              c.close();
            },
          }),
        } as any;
      },
    });
    const many = Array.from({ length: 8 }, (_, i) => ({
      id: `u${i}`,
      role: 'user' as const,
      parts: [{ type: 'text' as const, text: 'x'.repeat(100) }],
    }));
    const { baseUrl, token } = await start(model, 60_000, {
      limit: { context: 200_000, output: 100 },
      summarize: async () => '摘要',
    });
    const session = await createSession(baseUrl, token);
    const res = await chat(baseUrl, token, session.id, many);
    expect(res.status).toBe(200);
    expect(res.body).toContain('重试成功');
    const list = await waitForMessages(baseUrl, token, session.id, (msgs) =>
      msgs.some((m) => m.metadata?.kind === 'compaction')
    );
    expect(list.find((m) => m.metadata?.kind === 'compaction')?.metadata.compaction).toMatchObject({
      reason: 'overflow',
    });
  });

  it('workspace 权限模式自动放行 write/edit，bash 仍需审批', async () => {
    const { baseUrl, token, root } = await start(
      mockModel([
        [toolCall('write', { path: 'perm.txt', content: 'ok' })],
        [toolCall('edit', { path: 'perm.txt', oldString: 'ok', newString: 'done' })],
        [jsonReply('好')],
      ])
    );
    const session = await createSession(baseUrl, token);
    const res = await chatBody(baseUrl, token, {
      sessionID: session.id,
      messages: [userMsg('u1')],
      permissionMode: 'workspace',
    });
    expect(res.status).toBe(200);
    expect(res.text).not.toContain('tool-approval-request');
    await expect(readFile(join(root, 'perm.txt'), 'utf8')).resolves.toBe('done');

    const bash = await start(mockModel([[toolCall('bash', { command: 'echo hi' })]]));
    const bashSession = await createSession(bash.baseUrl, bash.token);
    const bashRes = await chatBody(bash.baseUrl, bash.token, {
      sessionID: bashSession.id,
      messages: [userMsg('u1')],
      permissionMode: 'workspace',
    });
    expect(bashRes.text).toContain('tool-approval-request');
  });

  it('full 权限模式所有工具都不需要审批', async () => {
    const { baseUrl, token } = await start(
      mockModel([[toolCall('bash', { command: 'echo full-ok' })], [jsonReply('好')]])
    );
    const session = await createSession(baseUrl, token);
    const res = await chatBody(baseUrl, token, {
      sessionID: session.id,
      messages: [userMsg('u1')],
      permissionMode: 'full',
    });
    expect(res.status).toBe(200);
    expect(res.text).not.toContain('tool-approval-request');
    expect(res.text).toContain('full-ok');
  });

  it('bash 非零退出码作为工具结果返回，不中断本轮', async () => {
    const { baseUrl, token } = await start(
      mockModel([[toolCall('bash', { command: 'exit 3' })], [jsonReply('好')]])
    );
    const session = await createSession(baseUrl, token);
    const res = await chatBody(baseUrl, token, {
      sessionID: session.id,
      messages: [userMsg('u1')],
      permissionMode: 'full',
    });
    expect(res.status).toBe(200);
    expect(res.text).toContain('"code":3');
    expect(res.text).toContain('好');
  });

  it('轮次上限产生的 system notice 不会让下一轮 500', async () => {
    const STEP_LIMIT = 3;
    const steps = [
      ...Array.from({ length: STEP_LIMIT }, (_, i) => [
        toolCall('read', { path: 'x.txt' }, `c${i}`),
      ]),
      [jsonReply('好')],
    ];
    const { baseUrl, token, root } = await start(mockModel(steps), 60_000, {
      agents: { build: { steps: STEP_LIMIT } },
    });
    await writeFile(join(root, 'x.txt'), 'x');
    const session = await createSession(baseUrl, token);
    const first = await chatBody(baseUrl, token, {
      sessionID: session.id,
      messages: [userMsg('u1')],
    });
    expect(first.status).toBe(200);
    const list = await waitForMessages(
      baseUrl,
      token,
      session.id,
      (msgs) => msgs.some((m) => m.role === 'system' && m.metadata?.kind === 'notice'),
      10_000
    );
    const second = await chatBody(baseUrl, token, {
      sessionID: session.id,
      messages: [...list, { id: 'u2', role: 'user', parts: [{ type: 'text', text: '继续' }] }],
    });
    expect(second.status).toBe(200);
  });

  it('模型适配器收到 modelID 对应的 upstreamID', async () => {
    let seen: any;
    const { baseUrl, token } = await start(mockModel([[jsonReply('好')]]), 60_000, {
      modelID: 'real-model',
      factory: (entry) => {
        seen = entry;
        return mockModel([[jsonReply('好')]]);
      },
    });
    const session = await createSession(baseUrl, token);
    await chat(baseUrl, token, session.id, [userMsg('u1')]);
    expect(seen.info.id).toBe('m');
    expect(seen.upstreamID).toBe('real-model');
  });
});

describe('文件、生成与 CORS', () => {
  const jsonHeaders = (token: string) => ({
    ...auth(token),
    'content-type': 'application/json',
  });

  it('文件读写只允许 location 内路径', async () => {
    const { baseUrl, token, root } = await start(mockModel([[jsonReply('好')]]));
    const write = await fetch(
      `${baseUrl}/v1/files?location=${encodeURIComponent(root)}&path=${encodeURIComponent('.lane/lane.json')}`,
      { method: 'POST', headers: jsonHeaders(token), body: JSON.stringify({ content: '{"a":1}' }) }
    );
    expect(write.status).toBe(200);
    const read = await (
      await fetch(
        `${baseUrl}/v1/files?location=${encodeURIComponent(root)}&path=${encodeURIComponent('.lane/lane.json')}`,
        { headers: auth(token) }
      )
    ).json();
    expect(read.content).toBe('{"a":1}');

    for (const bad of ['../secret', '/etc/passwd']) {
      const res = await fetch(
        `${baseUrl}/v1/files?location=${encodeURIComponent(root)}&path=${encodeURIComponent(bad)}`,
        { headers: auth(token) }
      );
      expect(res.status).toBe(400);
    }

    const outside = await mkdtemp(join(tmpdir(), 'lane-outside-'));
    await writeFile(join(outside, 'secret'), 'x');
    await symlink(outside, join(root, 'link'), 'dir');
    const escaped = await fetch(
      `${baseUrl}/v1/files?location=${encodeURIComponent(root)}&path=${encodeURIComponent('link/secret')}`,
      { headers: auth(token) }
    );
    expect(escaped.status).toBe(400);

    const big = await fetch(
      `${baseUrl}/v1/files?location=${encodeURIComponent(root)}&path=${encodeURIComponent('big.txt')}`,
      {
        method: 'POST',
        headers: jsonHeaders(token),
        body: JSON.stringify({ content: 'x'.repeat(1024 * 1024 + 1) }),
      }
    );
    expect(big.status).toBe(400);
  });

  it('files/list 列目录、目录优先排序，越界 400', async () => {
    const { baseUrl, token, root } = await start(mockModel([[jsonReply('好')]]));
    await mkdir(join(root, 'sandbox', 'zdir'), { recursive: true });
    await mkdir(join(root, 'sandbox', 'adir'));
    await writeFile(join(root, 'sandbox', 'b.txt'), 'b');
    await writeFile(join(root, 'sandbox', 'a.txt'), 'a');

    const res = await fetch(
      `${baseUrl}/v1/files/list?location=${encodeURIComponent(root)}&dir=sandbox`,
      { headers: auth(token) }
    );
    expect(res.status).toBe(200);
    const { entries } = await res.json();
    expect(entries).toEqual([
      { name: 'adir', path: 'sandbox/adir', dir: true },
      { name: 'zdir', path: 'sandbox/zdir', dir: true },
      { name: 'a.txt', path: 'sandbox/a.txt', dir: false },
      { name: 'b.txt', path: 'sandbox/b.txt', dir: false },
    ]);

    for (const bad of ['../', '/etc']) {
      const escaped = await fetch(
        `${baseUrl}/v1/files/list?location=${encodeURIComponent(root)}&dir=${encodeURIComponent(bad)}`,
        { headers: auth(token) }
      );
      expect(escaped.status).toBe(400);
      expect(await escaped.json()).toMatchObject({ code: 'invalid-request' });
    }

    const missing = await fetch(
      `${baseUrl}/v1/files/list?location=${encodeURIComponent(root)}&dir=missing`,
      { headers: auth(token) }
    );
    expect(missing.status).toBe(404);
    expect(await missing.json()).toMatchObject({ code: 'not-found' });

    const file = await fetch(
      `${baseUrl}/v1/files/list?location=${encodeURIComponent(root)}&dir=${encodeURIComponent('sandbox/a.txt')}`,
      { headers: auth(token) }
    );
    expect(file.status).toBe(400);
    expect(await file.json()).toMatchObject({ code: 'invalid-request' });
  });

  it('files/bytes 写入二进制并可读回，base64 解码正确', async () => {
    const { baseUrl, token, root } = await start(mockModel([[jsonReply('好')]]));
    const bytes = Buffer.from([0, 1, 2, 127, 128, 255, 254, 10, 13]);
    const res = await fetch(
      `${baseUrl}/v1/files/bytes?location=${encodeURIComponent(root)}&path=${encodeURIComponent('nested/deep/bin.dat')}`,
      {
        method: 'POST',
        headers: jsonHeaders(token),
        body: JSON.stringify({ data: bytes.toString('base64') }),
      }
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    await expect(readFile(join(root, 'nested/deep/bin.dat'))).resolves.toEqual(bytes);
  });

  it('files/bytes 拒绝 ../，单请求 10MB 级文件可写入', async () => {
    const { baseUrl, token, root } = await start(mockModel([[jsonReply('好')]]));
    for (const bad of ['../x.bin', '/etc/x.bin']) {
      const res = await fetch(
        `${baseUrl}/v1/files/bytes?location=${encodeURIComponent(root)}&path=${encodeURIComponent(bad)}`,
        {
          method: 'POST',
          headers: jsonHeaders(token),
          body: JSON.stringify({ data: Buffer.from('x').toString('base64') }),
        }
      );
      expect(res.status).toBe(400);
      expect(await res.json()).toMatchObject({ code: 'invalid-request' });
    }

    const oversize = Buffer.alloc(10 * 1024 * 1024 + 1).toString('base64');
    const tooBig = await fetch(
      `${baseUrl}/v1/files/bytes?location=${encodeURIComponent(root)}&path=big.bin`,
      {
        method: 'POST',
        headers: jsonHeaders(token),
        body: JSON.stringify({ data: oversize }),
      }
    );
    expect(tooBig.status).toBe(200);
    expect(await tooBig.json()).toEqual({ ok: true });
  });

  it('files/uploads 分片拼接后写入工作区，乱序 400', async () => {
    const { baseUrl, token, root } = await start(mockModel([[jsonReply('好')]]));
    const startRes = await fetch(
      `${baseUrl}/v1/files/uploads?location=${encodeURIComponent(root)}`,
      {
        method: 'POST',
        headers: jsonHeaders(token),
        body: JSON.stringify({ path: 'uploads/big.txt' }),
      }
    );
    expect(startRes.status).toBe(200);
    const { uploadId } = await startRes.json();

    const chunk = (index: number, text: string) =>
      fetch(`${baseUrl}/v1/files/uploads/${uploadId}/chunks`, {
        method: 'POST',
        headers: jsonHeaders(token),
        body: JSON.stringify({ index, data: Buffer.from(text).toString('base64') }),
      });

    expect((await chunk(0, 'hello ')).status).toBe(200);
    expect((await chunk(2, '!')).status).toBe(400); // 跳片拒绝
    expect((await chunk(1, 'world')).status).toBe(200);
    const done = await fetch(`${baseUrl}/v1/files/uploads/${uploadId}/complete`, {
      method: 'POST',
      headers: jsonHeaders(token),
    });
    expect(done.status).toBe(200);
    const completed = await done.json();
    expect(completed.size).toBe(11);
    expect(completed.path.endsWith('uploads/big.txt')).toBe(true);
    await expect(readFile(join(root, 'uploads/big.txt'), 'utf8')).resolves.toBe('hello world');
    // 任务已结束，重复 complete 404
    const again = await fetch(`${baseUrl}/v1/files/uploads/${uploadId}/complete`, {
      method: 'POST',
      headers: jsonHeaders(token),
    });
    expect(again.status).toBe(404);
  });

  it('/v1/generate 选模型并返回 text，非法参数 400', async () => {
    const model = new MockLanguageModelV4({
      provider: 'test',
      modelId: 'm',
      doGenerate: async () =>
        ({
          content: [{ type: 'text', text: '生成结果' }],
          finishReason: { unified: 'stop', raw: 'stop' },
          usage: usage(),
          warnings: [],
        }) as any,
    });
    const { baseUrl, token, root } = await start(model, 60_000, {
      agents: { build: { system: '角色指令' } },
    });
    const ok = await fetch(`${baseUrl}/v1/generate?location=${encodeURIComponent(root)}`, {
      method: 'POST',
      headers: jsonHeaders(token),
      body: JSON.stringify({ prompt: '写一句', agent: 'build' }),
    });
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ text: '生成结果' });

    const badModel = await fetch(`${baseUrl}/v1/generate`, {
      method: 'POST',
      headers: jsonHeaders(token),
      body: JSON.stringify({ prompt: 'x', model: { providerID: 'test', id: 'missing' } }),
    });
    expect(badModel.status).toBe(400);
    const badAgent = await fetch(`${baseUrl}/v1/generate`, {
      method: 'POST',
      headers: jsonHeaders(token),
      body: JSON.stringify({ prompt: 'x', agent: 'missing' }),
    });
    expect(badAgent.status).toBe(400);
    const huge = await fetch(`${baseUrl}/v1/generate`, {
      method: 'POST',
      headers: jsonHeaders(token),
      body: JSON.stringify({ prompt: 'x'.repeat(64 * 1024 + 1) }),
    });
    expect(huge.status).toBe(400);
  });

  it('/v1/generate stream=true 返回 UI message stream', async () => {
    const { baseUrl, token, root } = await start(mockModel([[textDelta('流式'), finish()]]));
    const res = await fetch(`${baseUrl}/v1/generate?location=${encodeURIComponent(root)}`, {
      method: 'POST',
      headers: jsonHeaders(token),
      body: JSON.stringify({ prompt: '写一句', stream: true }),
    });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/event-stream');
    expect(await res.text()).toContain('"delta":"流式"');
  });

  it('/v1/generate skill 注入 system，未知技能 400', async () => {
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
                usage: usage(),
              });
              c.close();
            },
          }),
        } as any;
      },
    });
    const { baseUrl, token, root } = await start(model);
    const ok = await fetch(`${baseUrl}/v1/generate?location=${encodeURIComponent(root)}`, {
      method: 'POST',
      headers: jsonHeaders(token),
      body: JSON.stringify({ prompt: '写一句', stream: true, skill: 'create-skill' }),
    });
    expect(ok.status).toBe(200);
    await ok.text();
    expect(prompt).toContain('Create Skill');

    const bad = await fetch(`${baseUrl}/v1/generate?location=${encodeURIComponent(root)}`, {
      method: 'POST',
      headers: jsonHeaders(token),
      body: JSON.stringify({ prompt: 'x', skill: 'missing' }),
    });
    expect(bad.status).toBe(400);
  });

  it('CORS 只回放允许的 Origin，OPTIONS 204', async () => {
    const { baseUrl } = await start(mockModel([[jsonReply('好')]]), 60_000, {
      cors: ['http://localhost:5173'],
    });
    const ok = await fetch(`${baseUrl}/v1/chat`, {
      method: 'OPTIONS',
      headers: { Origin: 'http://localhost:5173' },
    });
    expect(ok.status).toBe(204);
    expect(ok.headers.get('access-control-allow-origin')).toBe('http://localhost:5173');
    const bad = await fetch(`${baseUrl}/v1/chat`, {
      method: 'OPTIONS',
      headers: { Origin: 'http://evil.test' },
    });
    expect(bad.headers.get('access-control-allow-origin')).toBeNull();
  });
});

describe('/v1/sessions/:id/steer', () => {
  const steer = (baseUrl: string, token: string, id: string, body: unknown) =>
    fetch(`${baseUrl}/v1/sessions/${id}/steer`, {
      method: 'POST',
      headers: { ...auth(token), 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });

  it('未知会话 404、未运行 409、空 text 400', async () => {
    const { baseUrl, token } = await start(mockModel([[jsonReply('ok')]]));
    const session = await createSession(baseUrl, token);
    expect((await steer(baseUrl, token, 'nope', { text: 'x' })).status).toBe(404);
    expect((await steer(baseUrl, token, session.id, { text: 'x' })).status).toBe(409);
    expect((await steer(baseUrl, token, session.id, { text: '  ' })).status).toBe(400);
  });

  it('运行中注入到下一个 step，并随 assistant 消息落库', async () => {
    const prompts: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let first = true;
    const model = new MockLanguageModelV4({
      provider: 'test',
      modelId: 'm',
      doStream: async (params) => {
        prompts.push(JSON.stringify(params.prompt));
        const step = first;
        first = false;
        return {
          stream: new ReadableStream({
            async start(c) {
              c.enqueue({ type: 'text-start', id: step ? 't1' : 't2' });
              c.enqueue({
                type: 'text-delta',
                id: step ? 't1' : 't2',
                delta: step ? '先做第一步' : '收到追问，改走 B',
              });
              if (step) await gate;
              c.enqueue({ type: 'text-end', id: step ? 't1' : 't2' });
              c.enqueue({
                type: 'finish',
                finishReason: { unified: 'stop', raw: 'stop' },
                usage: usage(),
              });
              c.close();
            },
          }),
        } as any;
      },
    });
    const { baseUrl, token } = await start(model);
    const session = await createSession(baseUrl, token);
    const res = await fetch(`${baseUrl}/v1/chat`, {
      method: 'POST',
      headers: { ...auth(token), 'content-type': 'application/json' },
      body: JSON.stringify({ sessionID: session.id, messages: [userMsg('开始')] }),
    });
    expect(res.status).toBe(200);
    const reader = res.body!.getReader();
    // 先拿到第一个 chunk，确认 run 已启动、运行位已占住。
    expect((await reader.read()).done).toBe(false);
    const accepted = await steer(baseUrl, token, session.id, {
      id: 's1',
      text: '改用 B 方案',
    });
    expect(accepted.status).toBe(202);
    release();
    const decoder = new TextDecoder();
    let body = '';
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      body += decoder.decode(value, { stream: true });
    }
    expect(body).toContain('steering-message');
    expect(body).toContain('s1');
    expect(prompts.some((prompt) => prompt.includes('改用 B 方案'))).toBe(true);
    const list = await waitForMessages(baseUrl, token, session.id, (items) =>
      items.some((message) => message.role === 'assistant')
    );
    const assistant = list.find((message) => message.role === 'assistant');
    expect(JSON.stringify(assistant)).toContain('steering-message');
    expect(JSON.stringify(assistant)).toContain('s1');
  });
});

describe('/v1/chat 并发会话', () => {
  it('不同 session 可以同时流式运行，同一 session 再次请求 409', async () => {
    const releases: Array<() => void> = [];
    const model = new MockLanguageModelV4({
      provider: 'test',
      modelId: 'm',
      doStream: async () => {
        let release!: () => void;
        const gate = new Promise<void>((resolve) => (release = resolve));
        releases.push(release);
        const id = `t${releases.length}`;
        return {
          stream: new ReadableStream({
            async start(c) {
              c.enqueue({ type: 'text-start', id });
              c.enqueue({ type: 'text-delta', id, delta: 'ok' });
              await gate;
              c.enqueue({ type: 'text-end', id });
              c.enqueue({
                type: 'finish',
                finishReason: { unified: 'stop', raw: 'stop' },
                usage: usage(),
              });
              c.close();
            },
          }),
        } as any;
      },
    });
    const { baseUrl, token } = await start(model);
    const a = await createSession(baseUrl, token);
    const b = await createSession(baseUrl, token);
    const headers = { ...auth(token), 'content-type': 'application/json' };
    // message.id 是全局主键，两个会话要用不同的 id（真实场景由渲染端生成 UUID）。
    const post = (sessionID: string, messageID: string) =>
      fetch(`${baseUrl}/v1/chat`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          sessionID,
          messages: [{ id: messageID, role: 'user', parts: [{ type: 'text', text: 'x' }] }],
        }),
      });

    const resA = await post(a.id, 'ua');
    expect(resA.status).toBe(200);
    const resB = await post(b.id, 'ub');
    expect(resB.status).toBe(200);
    expect((await post(a.id, 'ua2')).status).toBe(409);

    const readerA = resA.body!.getReader();
    const readerB = resB.body!.getReader();
    expect((await readerA.read()).done).toBe(false);
    expect((await readerB.read()).done).toBe(false);
    for (const release of releases) release();

    const drain = async (reader: ReadableStreamDefaultReader<Uint8Array>) => {
      const decoder = new TextDecoder();
      let text = '';
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        text += decoder.decode(value, { stream: true });
      }
      return text;
    };
    expect(await drain(readerA)).toContain('[DONE]');
    expect(await drain(readerB)).toContain('[DONE]');
  });
});

describe('插件宿主', () => {
  it('/v1/plugins 列出内置插件，模型可以调用插件注册的工具', async () => {
    const plugin: LanePlugin = {
      manifest: {
        id: 'test.echo',
        version: '0.1.0',
        apiVersion: '1',
        kinds: ['tool'],
        permissions: [],
      },
      setup(ctx) {
        ctx.tools.register({
          name: 'echo_plugin',
          create: () => ({
            name: 'echo_plugin',
            description: 'Echo text',
            schema: z.object({ text: z.string() }),
            requiresPermission: false,
            execute: async (input) => ({ echoed: (input as { text: string }).text }),
          }),
        });
      },
    };
    const model = mockModel([
      [toolCall('echo_plugin', { text: 'hi' }, 'c1')],
      [textDelta('ok'), finish()],
    ]);
    const { baseUrl, token } = await start(model, 60_000, { plugins: [plugin] });

    const list = await (await fetch(`${baseUrl}/v1/plugins`, { headers: auth(token) })).json();
    expect(list.storage).toBe('sqlite');
    expect(list.sources).toEqual(
      expect.arrayContaining([
        { id: 'test.model.adapter', module: '<instance>', status: 'loaded' },
        { id: 'test.echo', module: '<instance>', status: 'loaded' },
      ])
    );
    expect(list.plugins.map((item: any) => item.id)).toEqual(
      expect.arrayContaining([
        'lane.tool.fs',
        'lane.tool.search',
        'lane.tool.shell',
        'lane.tool.web',
        'lane.tool.question',
        'lane.model.openai-compatible',
        'lane.policy.permission-mode',
        'lane.skill.local',
        'test.echo',
      ])
    );
    const fsPlugin = list.plugins.find((item: any) => item.id === 'lane.tool.fs');
    const searchPlugin = list.plugins.find((item: any) => item.id === 'lane.tool.search');
    const shellPlugin = list.plugins.find((item: any) => item.id === 'lane.tool.shell');
    const webPlugin = list.plugins.find((item: any) => item.id === 'lane.tool.web');
    const questionPlugin = list.plugins.find((item: any) => item.id === 'lane.tool.question');
    const modelPlugin = list.plugins.find(
      (item: any) => item.id === 'lane.model.openai-compatible'
    );
    const policyPlugin = list.plugins.find(
      (item: any) => item.id === 'lane.policy.permission-mode'
    );
    const skillPlugin = list.plugins.find((item: any) => item.id === 'lane.skill.local');
    expect(fsPlugin?.status).toBe('loaded');
    expect(fsPlugin?.registrations.tools).toEqual(
      expect.arrayContaining(['read', 'write', 'edit'])
    );
    expect(searchPlugin?.registrations.tools).toEqual(expect.arrayContaining(['grep', 'glob']));
    expect(shellPlugin?.registrations.tools).toEqual(['bash']);
    expect(webPlugin?.registrations.tools).toEqual(['web_search']);
    expect(questionPlugin?.registrations.tools).toEqual(['question']);
    expect(modelPlugin?.registrations.models).toEqual(['openai-compatible']);
    expect(policyPlugin?.registrations.policies).toEqual(['permission-mode']);
    expect(skillPlugin?.registrations.skills).toEqual(['local']);

    const session = await createSession(baseUrl, token);
    const result = await chat(baseUrl, token, session.id, [userMsg('echo')]);
    expect(result.status).toBe(200);
    expect(result.body).toContain('echo_plugin');
    expect(result.body).toContain('ok');
  });

  it('插件视图描述符按注册的定义校验，坏描述符被跳过', async () => {
    const plugin: LanePlugin = {
      manifest: {
        id: 'test.view',
        version: '0.1.0',
        apiVersion: '1',
        kinds: ['tool', 'view'],
        permissions: [],
      },
      setup(ctx) {
        ctx.views.register({
          kind: 'demo-card',
          version: 1,
          surface: 'card',
          propsSchema: z.object({ text: z.string() }),
        });
        ctx.tools.register({
          name: 'demo_view_tool',
          create: () => ({
            name: 'demo_view_tool',
            description: 'Return a valid and an invalid view descriptor',
            schema: z.object({}),
            requiresPermission: false,
            execute: async () => ({}),
            present: () => [
              { kind: 'demo-card', version: 1, props: { text: 'ok' } },
              { kind: 'demo-card', version: 1, props: { text: 1 } },
              { kind: 'unknown-card', version: 1, props: {} },
            ],
          }),
        });
      },
    };
    const model = mockModel([[toolCall('demo_view_tool', {}, 'c1')], [textDelta('ok'), finish()]]);
    const { baseUrl, token } = await start(model, 60_000, { plugins: [plugin] });
    const session = await createSession(baseUrl, token);

    await chat(baseUrl, token, session.id, [userMsg('demo')]);
    const list = await waitForMessages(baseUrl, token, session.id, (msgs) =>
      msgs.some(
        (m) =>
          m.role === 'assistant' &&
          m.parts?.some(
            (p: any) => p.type === 'tool-demo_view_tool' && p.state === 'output-available'
          )
      )
    );
    const part = list
      .flatMap((m) => m.parts ?? [])
      .find((p: any) => p.type === 'tool-demo_view_tool');
    expect(part.toolMetadata?.laneViews).toEqual([
      { kind: 'demo-card', version: 1, props: { text: 'ok' } },
    ]);

    const plugins = await (await fetch(`${baseUrl}/v1/plugins`, { headers: auth(token) })).json();
    expect(plugins.plugins.find((item: any) => item.id === 'test.view')?.views).toEqual([
      { kind: 'demo-card', version: 1, surface: 'card' },
    ]);
  });

  it('同一 view kind 的多个版本都保留，presenter 输出旧版本仍落库', async () => {
    const plugin: LanePlugin = {
      manifest: {
        id: 'test.view.versions',
        version: '0.1.0',
        apiVersion: '1',
        kinds: ['tool', 'view'],
        permissions: [],
      },
      setup(ctx) {
        const propsSchema = z.object({ text: z.string() });
        ctx.views.register({ kind: 'versioned-card', version: 1, surface: 'card', propsSchema });
        ctx.views.register({ kind: 'versioned-card', version: 2, surface: 'card', propsSchema });
        ctx.tools.register({
          name: 'versioned_view_tool',
          create: () => ({
            name: 'versioned_view_tool',
            description: 'Emit a v1 view descriptor',
            schema: z.object({}),
            requiresPermission: false,
            execute: async () => ({}),
            present: () => [{ kind: 'versioned-card', version: 1, props: { text: 'v1' } }],
          }),
        });
      },
    };
    const model = mockModel([
      [toolCall('versioned_view_tool', {}, 'c1')],
      [textDelta('ok'), finish()],
    ]);
    const { baseUrl, token } = await start(model, 60_000, { plugins: [plugin] });
    const session = await createSession(baseUrl, token);

    await chat(baseUrl, token, session.id, [userMsg('versions')]);
    const list = await waitForMessages(baseUrl, token, session.id, (msgs) =>
      msgs.some(
        (m) =>
          m.role === 'assistant' &&
          m.parts?.some(
            (p: any) => p.type === 'tool-versioned_view_tool' && p.state === 'output-available'
          )
      )
    );
    const part = list
      .flatMap((m) => m.parts ?? [])
      .find((p: any) => p.type === 'tool-versioned_view_tool');
    expect(part.toolMetadata?.laneViews).toEqual([
      { kind: 'versioned-card', version: 1, props: { text: 'v1' } },
    ]);

    const plugins = await (await fetch(`${baseUrl}/v1/plugins`, { headers: auth(token) })).json();
    expect(plugins.plugins.find((item: any) => item.id === 'test.view.versions')?.views).toEqual([
      { kind: 'versioned-card', version: 1, surface: 'card' },
      { kind: 'versioned-card', version: 2, surface: 'card' },
    ]);
  });

  it('插件工具声明 requiresPermission 时也进入审批', async () => {
    const plugin: LanePlugin = {
      manifest: {
        id: 'test.danger',
        version: '0.1.0',
        apiVersion: '1',
        kinds: ['tool'],
        permissions: ['shell'],
      },
      setup(ctx) {
        ctx.tools.register({
          name: 'danger_plugin',
          create: () => ({
            name: 'danger_plugin',
            description: 'Dangerous action',
            schema: z.object({}),
            requiresPermission: true,
            execute: async () => ({ ok: true }),
          }),
        });
      },
    };
    const model = mockModel([[toolCall('danger_plugin', {}, 'c1')]]);
    const { baseUrl, token } = await start(model, 60_000, { plugins: [plugin] });
    const session = await createSession(baseUrl, token);
    const result = await chat(baseUrl, token, session.id, [userMsg('danger')]);

    expect(result.status).toBe(200);
    expect(result.chunks.some((chunk) => chunk.type === 'tool-approval-request')).toBe(true);
  });

  it('模型适配器插件可以驱动一轮聊天', async () => {
    const model = mockModel([[textDelta('adapter-ok'), finish()]]);
    const plugin: LanePlugin = {
      manifest: {
        id: 'test.model',
        version: '0.1.0',
        apiVersion: '1',
        kinds: ['model'],
        permissions: [],
      },
      setup(ctx) {
        ctx.models.register({
          id: 'test-adapter',
          supports: (entry) => (entry as { info: { provider: string } }).info.provider === 'test',
          create: () => model as any,
        });
      },
    };
    const { baseUrl, token } = await start(model, 60_000, {
      factory: null,
      plugins: [plugin],
    });
    const session = await createSession(baseUrl, token);
    const result = await chat(baseUrl, token, session.id, [userMsg('hi')]);

    expect(result.status).toBe(200);
    expect(result.body).toContain('adapter-ok');
  });
});
