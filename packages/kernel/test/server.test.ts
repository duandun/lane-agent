import { describe, expect, it } from 'vitest';
import type { AddressInfo } from 'node:net';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MockLanguageModelV4 } from 'ai/test';
import { createLaneServer, issueToken } from '../src/server';
import { EVENT, uiMessageSchema, type LaneEvent } from '@lane/lane-protocol';

async function start(model: unknown, ttlMs = 60_000) {
  const root = await mkdtemp(join(tmpdir(), 'lane-'));
  const { token } = issueToken(ttlMs);
  const app = createLaneServer({ root, token, model: model as any });
  const server = app.listen(0);
  await new Promise((r) => server.once('listening', r));
  const port = (server.address() as AddressInfo).port;
  return { server, root, token, baseUrl: `http://127.0.0.1:${port}` };
}

const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

// 读 SSE 直到 pred 命中或超时；最后一个事件命中后立即断开。
async function readEventsUntil(
  baseUrl: string,
  token: string,
  pred: (e: LaneEvent) => boolean,
  timeoutMs = 3000,
  lastEventId?: string
): Promise<LaneEvent[]> {
  const headers: Record<string, string> = { ...auth(token) };
  if (lastEventId) headers['Last-Event-ID'] = lastEventId;
  const ac = new AbortController();
  const res = await fetch(`${baseUrl}/v1/events`, { headers, signal: ac.signal });
  const reader = res.body!.getReader();
  const dec = new TextDecoder();
  let buf = '';
  const out: LaneEvent[] = [];
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let i = buf.indexOf('\n\n');
      while (i !== -1) {
        const line = buf
          .slice(0, i)
          .split('\n')
          .find((x) => x.startsWith('data: '));
        buf = buf.slice(i + 2);
        i = buf.indexOf('\n\n');
        if (!line) continue;
        out.push(JSON.parse(line.slice(6)));
        if (pred(out[out.length - 1])) return out;
      }
    }
  } catch {
    // abort 后视为读完
  } finally {
    clearTimeout(timer);
    ac.abort();
  }
  return out;
}

// 构造规范 v4 流：每个 step 的 delta 前补 start、finish 前补 end，缺失 finish 时按 tool-call 补。
// steps[i] 是第 i 次模型调用的 part 序列，耗尽后复用最后一步。
const usage = () => ({ inputTokens: { total: 1 }, outputTokens: { total: 1 } });

function buildMock(steps: any[][], onCall?: (messages: any) => void): MockLanguageModelV4 {
  let i = 0;
  return new MockLanguageModelV4({
    provider: 'test',
    modelId: 'm',
    doStream: async (opts: any) => {
      onCall?.(opts.prompt);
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

function mockModel(steps: any[][]): MockLanguageModelV4 {
  return buildMock(steps);
}

function recordingModel(steps: any[][]): { model: MockLanguageModelV4; calls: any[] } {
  const calls: any[] = [];
  return { model: buildMock(steps, (messages) => calls.push(messages)), calls };
}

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

const prompt = (baseUrl: string, token: string, id: string, text: string) =>
  fetch(`${baseUrl}/v1/sessions/${id}/prompt`, {
    method: 'POST',
    headers: auth(token),
    body: JSON.stringify({ text }),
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
  it('创建会话返回 id，prompt 后 messages 含 user 消息', async () => {
    const { baseUrl, token } = await start(mockModel([[textDelta('ok'), finish()]]));
    const session = await createSession(baseUrl, token);
    expect(typeof session.id).toBe('string');
    await prompt(baseUrl, token, session.id, 'hi');
    const messages = await (
      await fetch(`${baseUrl}/v1/sessions/${session.id}/messages`, { headers: auth(token) })
    ).json();
    expect(
      messages.data.some(
        (m: any) =>
          m.role === 'user' && m.parts?.some((p: any) => p.type === 'text' && p.text === 'hi')
      )
    ).toBe(true);
  });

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

describe('权限桥', () => {
  it('deny 后工具失败且文件未写', async () => {
    const { baseUrl, token, root } = await start(
      mockModel([[toolCall('write', { path: 'x.txt', content: 'x' })], [textDelta('ok'), finish()]])
    );
    const session = await createSession(baseUrl, token);
    const askedEvents = readEventsUntil(baseUrl, token, (e) => e.type === EVENT.PermissionAsked);
    await prompt(baseUrl, token, session.id, 'write');
    const asked = (await askedEvents).find((e) => e.type === EVENT.PermissionAsked);
    expect(asked).toBeDefined();

    const failedEvents = readEventsUntil(baseUrl, token, (e) => e.type === EVENT.ToolFailed);
    const decided = await fetch(`${baseUrl}/v1/permissions/${(asked!.data as any).id}`, {
      method: 'POST',
      headers: auth(token),
      body: JSON.stringify({ decision: 'deny' }),
    });
    expect(decided.status).toBe(200);
    const failed = (await failedEvents).find((e) => e.type === EVENT.ToolFailed);
    expect(failed).toBeDefined();
    await expect(readFile(join(root, 'x.txt'))).rejects.toThrow();
  });

  it('中断挂起的权限审批后 turn 结束、会话可复用且文件未写', async () => {
    const { baseUrl, token, root } = await start(
      mockModel([[toolCall('write', { path: 'x.txt', content: 'x' })]])
    );
    const session = await createSession(baseUrl, token);

    // 先等到权限请求出现，确认审批已挂起。
    const askedEvents = readEventsUntil(baseUrl, token, (e) => e.type === EVENT.PermissionAsked);
    await prompt(baseUrl, token, session.id, 'write');
    const asked = (await askedEvents).find((e) => e.type === EVENT.PermissionAsked);
    expect(asked).toBeDefined();

    // 用 Last-Event-ID 续传，避免中断事件在订阅建立前广播而漏掉。
    const endEvents = readEventsUntil(
      baseUrl,
      token,
      (e) => e.type === EVENT.TurnInterrupted || e.type === EVENT.TurnFailed,
      3000,
      asked!.id
    );
    const interrupted = await fetch(`${baseUrl}/v1/sessions/${session.id}/interrupt`, {
      method: 'POST',
      headers: auth(token),
    });
    expect(interrupted.status).toBe(200);

    const ended = (await endEvents).find(
      (e) => e.type === EVENT.TurnInterrupted || e.type === EVENT.TurnFailed
    );
    expect(ended).toBeDefined();

    // 文件未被写入
    await expect(readFile(join(root, 'x.txt'))).rejects.toThrow();

    // 后续 prompt 不再 409
    const second = await prompt(baseUrl, token, session.id, 'again');
    expect(second.status).toBe(200);
  });
});

describe('错误分类', () => {
  it('模型抛异常 → 事件与消息标 upstream、retryable 且不回传堆栈', async () => {
    const boom = new MockLanguageModelV4({
      provider: 'test',
      modelId: 'm',
      doStream: async () => {
        throw new Error('secret stack trace');
      },
    });
    const { baseUrl, token } = await start(boom);
    const session = await createSession(baseUrl, token);
    const failedEvents = readEventsUntil(baseUrl, token, (e) => e.type === EVENT.TurnFailed);
    await prompt(baseUrl, token, session.id, 'x');
    const failedEvent = (await failedEvents).find((e) => e.type === EVENT.TurnFailed);
    expect(failedEvent?.data).toMatchObject({ code: 'upstream', retryable: true });
    expect(JSON.stringify(failedEvent?.data)).not.toContain('secret stack trace');

    const messages = await (
      await fetch(`${baseUrl}/v1/sessions/${session.id}/messages`, { headers: auth(token) })
    ).json();
    const failed = messages.data.find((m: any) => m.role === 'assistant');
    const err = failed?.metadata?.error;
    expect(err).toMatchObject({ code: 'upstream', retryable: true });
    expect(JSON.stringify(err)).not.toContain('secret stack trace');
  });
});

describe('历史重放', () => {
  it('首轮工具调用后，第二轮模型收到 assistant tool-call 与 tool 结果', async () => {
    const { model, calls } = recordingModel([
      [toolCall('grep', { pattern: 'x', path: '.' }, 'c1')],
      [textDelta('done'), finish()],
    ]);
    const { baseUrl, token } = await start(model);
    const session = await createSession(baseUrl, token);

    const firstDone = readEventsUntil(baseUrl, token, (e) => e.type === EVENT.TurnSucceeded);
    await prompt(baseUrl, token, session.id, 'write');
    await firstDone;

    const secondDone = readEventsUntil(baseUrl, token, (e) => e.type === EVENT.TurnSucceeded);
    await prompt(baseUrl, token, session.id, 'again');
    await secondDone;

    const secondTurn = calls.at(-1);
    const assistant = secondTurn.find((m: any) => m.role === 'assistant');
    expect(assistant).toBeDefined();
    expect(assistant.content.find((p: any) => p.type === 'tool-call')).toMatchObject({
      toolCallId: 'c1',
      toolName: 'grep',
    });
    const tool = secondTurn.find((m: any) => m.role === 'tool');
    expect(tool).toBeDefined();
    expect(tool.content.find((p: any) => p.type === 'tool-result')).toMatchObject({
      toolCallId: 'c1',
      toolName: 'grep',
    });
  });
});

describe('/v1/chat', () => {
  it('返回 UI message stream 且含 assistant 文本，GET messages 符合 uiMessageSchema', async () => {
    const { baseUrl, token } = await start(mockModel([[jsonReply('你好')]]));
    const session = await createSession(baseUrl, token);

    const res = await fetch(`${baseUrl}/v1/chat`, {
      method: 'POST',
      headers: { ...auth(token), 'content-type': 'application/json' },
      body: JSON.stringify({
        sessionID: session.id,
        messages: [{ id: 'u1', role: 'user', parts: [{ type: 'text', text: 'hi' }] }],
      }),
    });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/event-stream');
    const body = await res.text();
    expect(body).toContain('你好');
    expect(body).not.toContain('{"message"');
    expect(body).toContain('[DONE]');

    const messages = await (
      await fetch(`${baseUrl}/v1/sessions/${session.id}/messages`, { headers: auth(token) })
    ).json();
    const list = messages.data as any[];
    expect(list.some((m) => m.role === 'user')).toBe(true);
    const assistant = list.find((m) => m.role === 'assistant');
    expect(assistant).toBeDefined();
    expect(assistant.parts.some((p: any) => p.type === 'text' && p.text === '你好')).toBe(true);
    expect((assistant.metadata?.output as any)?.message).toBe('你好');
    for (const m of list) expect(uiMessageSchema.safeParse(m).success).toBe(true);
  });
});

describe('SSE 续传', () => {
  it('Last-Event-ID 从内存日志回放其后的事件', async () => {
    const { baseUrl, token } = await start(mockModel([[textDelta('ok'), finish()]]));
    const session = await createSession(baseUrl, token);
    const allEvents = readEventsUntil(baseUrl, token, (e) => e.type === EVENT.TurnSucceeded);
    await prompt(baseUrl, token, session.id, 'hi');
    const all = await allEvents;

    const replay = readEventsUntil(
      baseUrl,
      token,
      (e) => e.id === all[all.length - 1].id,
      3000,
      all[1].id
    );
    const replayed = await replay;
    expect(replayed.map((e) => e.id)).toEqual(all.slice(2).map((e) => e.id));
  });
});
