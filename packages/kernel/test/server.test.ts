import { describe, expect, it } from 'vitest';
import type { AddressInfo } from 'node:net';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MockLanguageModelV4 } from 'ai/test';
import { APICallError } from 'ai';
import { createLaneServer, issueToken } from '../src/server';
import { uiMessageSchema } from '@lane/lane-protocol';

async function start(model: unknown, ttlMs = 60_000) {
  const root = await mkdtemp(join(tmpdir(), 'lane-'));
  const { token } = issueToken(ttlMs);
  const app = createLaneServer({
    root,
    token,
    model: model as any,
    databasePath: join(root, 'kernel.db'),
  });
  const server = app.listen(0);
  await new Promise((r) => server.once('listening', r));
  const port = (server.address() as AddressInfo).port;
  return { server, root, token, baseUrl: `http://127.0.0.1:${port}` };
}

const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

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
// 结构化输出下模型的最终回复必须是符合 AgentOutput 的 JSON 文本。
const jsonReply = (message: string, id = 't1') => ({
  type: 'text-delta',
  id,
  delta: JSON.stringify({ message, filesChanged: [], nextSteps: [] }),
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
          { type: 'text-delta', id: 't1', delta: '{"message":"你' },
          { type: 'text-delta', id: 't1', delta: '好","filesChanged":[],"nextSteps":[]}' },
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

  it('消息可重建且符合 uiMessageSchema，metadata.output 落库', async () => {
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
    expect((assistant.metadata?.output as any)?.message).toBe('你好');
    for (const m of list) expect(uiMessageSchema.safeParse(m).success).toBe(true);
  });
});
