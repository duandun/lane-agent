import { describe, expect, it } from 'vitest';
import type { AddressInfo } from 'node:net';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { MockLanguageModelV4 } from 'ai/test';
import type { LanePlugin } from '@lane/lane-plugin';
import { createLaneServer, issueToken } from '../src/server';
import { DatabaseSync } from 'node:sqlite';
import { openSqliteStorage } from '../src/storage/sqlite';

const usage = () => ({ inputTokens: { total: 1 }, outputTokens: { total: 1 } });

/** 单步模型：直接吐结构化 JSON 回复，够 e2e 验证持久化用。 */
function mockModel(): MockLanguageModelV4 {
  const id = 't1';
  const delta = JSON.stringify({ message: '你好', filesChanged: [], nextSteps: [] });
  return new MockLanguageModelV4({
    provider: 'test',
    modelId: 'm',
    doStream: async () =>
      ({
        stream: new ReadableStream({
          start(c) {
            c.enqueue({ type: 'text-start', id });
            c.enqueue({ type: 'text-delta', id, delta });
            c.enqueue({ type: 'text-end', id });
            c.enqueue({
              type: 'finish',
              finishReason: { unified: 'stop', raw: 'stop' },
              usage: usage(),
            });
            c.close();
          },
        }),
      }) as any,
  });
}

function modelPlugin(): LanePlugin {
  return {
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
        supports: () => true,
        create: () => mockModel() as any,
      });
    },
  };
}

type Started = {
  baseUrl: string;
  token: string;
  dbPath: string;
  close: () => Promise<void>;
};

async function start(dbPath: string): Promise<Started> {
  const root = dirname(dbPath);
  const configPath = join(root, 'lane.json');
  await writeFile(
    configPath,
    JSON.stringify({
      providers: {
        test: {
          package: 'openai-compatible',
          settings: { baseURL: 'http://test', apiKey: 'k' },
          models: { m: { name: 'Mock' } },
        },
      },
      model: 'test/m',
    })
  );
  const { token } = issueToken(60_000);
  const { app, close: closeLaneServer } = await createLaneServer({
    token,
    dataDir: root,
    storageConfig: { path: dbPath },
    configPath,
    defaultLocation: root,
    plugins: [modelPlugin()],
  });
  const server = app.listen(0);
  await new Promise((r) => server.once('listening', r));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    baseUrl,
    token,
    dbPath,
    close: async () => {
      server.closeAllConnections();
      await new Promise<void>((r) => server.close(() => r()));
      await closeLaneServer();
    },
  };
}

const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
const userMsg = (text: string, id = 'u1') => ({
  id,
  role: 'user',
  parts: [{ type: 'text', text }],
});

async function openStore(dbPath: string) {
  return openSqliteStorage({
    dataDir: dirname(dbPath),
    config: { path: dbPath },
  });
}

async function createSessionHttp(baseUrl: string, token: string): Promise<{ id: string }> {
  const res = await fetch(`${baseUrl}/v1/sessions`, {
    method: 'POST',
    headers: auth(token),
    body: '{}',
  });
  return res.json();
}

async function chat(baseUrl: string, token: string, sessionId: string, messages: unknown[]) {
  const res = await fetch(`${baseUrl}/v1/chat`, {
    method: 'POST',
    headers: { ...auth(token), 'content-type': 'application/json' },
    body: JSON.stringify({ sessionID: sessionId, messages }),
  });
  await res.text();
  return res.status;
}

async function getMessages(baseUrl: string, token: string, id: string): Promise<any[]> {
  const res = await fetch(`${baseUrl}/v1/sessions/${id}/messages`, { headers: auth(token) });
  return (await res.json()).data;
}

async function waitForAssistant(baseUrl: string, token: string, id: string): Promise<any[]> {
  const deadline = Date.now() + 3000;
  while (Date.now() < deadline) {
    const list = await getMessages(baseUrl, token, id);
    if (list.some((m) => m.role === 'assistant')) return list;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error('等待 assistant 消息超时');
}

describe('持久化', () => {
  it('重启后会话与消息仍在，id 稳定', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'lane-e2e-'));
    const dbPath = join(dir, 'kernel.db');
    const s1 = await start(dbPath);
    const session = await createSessionHttp(s1.baseUrl, s1.token);
    expect(await chat(s1.baseUrl, s1.token, session.id, [userMsg('hi')])).toBe(200);
    await waitForAssistant(s1.baseUrl, s1.token, session.id);
    await s1.close();

    const s2 = await start(dbPath);
    const list = await (
      await fetch(`${s2.baseUrl}/v1/sessions`, { headers: auth(s2.token) })
    ).json();
    expect(list.data.map((s: any) => s.id)).toContain(session.id);
    const detail = await (
      await fetch(`${s2.baseUrl}/v1/sessions/${session.id}`, { headers: auth(s2.token) })
    ).json();
    expect(detail.id).toBe(session.id);
    const msgs = await getMessages(s2.baseUrl, s2.token, session.id);
    expect(msgs.map((m) => m.role)).toEqual(['user', 'assistant']);
    await s2.close();
    await rm(dir, { recursive: true, force: true });
  });

  it('DELETE 删除会话并级联删除消息行', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'lane-e2e-'));
    const dbPath = join(dir, 'kernel.db');
    const s = await start(dbPath);
    const session = await createSessionHttp(s.baseUrl, s.token);
    await chat(s.baseUrl, s.token, session.id, [userMsg('hi')]);
    await waitForAssistant(s.baseUrl, s.token, session.id);

    const del = await fetch(`${s.baseUrl}/v1/sessions/${session.id}`, {
      method: 'DELETE',
      headers: auth(s.token),
    });
    expect(del.status).toBe(200);
    expect(
      (await fetch(`${s.baseUrl}/v1/sessions/${session.id}`, { headers: auth(s.token) })).status
    ).toBe(404);
    await s.close();

    const store = await openStore(dbPath);
    expect((await store.listMessages(session.id, { limit: 10 })).data).toHaveLength(0);
    await store.close();
    await rm(dir, { recursive: true, force: true });
  });

  it('重命名重启后仍生效', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'lane-e2e-'));
    const dbPath = join(dir, 'kernel.db');
    const s1 = await start(dbPath);
    const session = await createSessionHttp(s1.baseUrl, s1.token);
    await fetch(`${s1.baseUrl}/v1/sessions/${session.id}`, {
      method: 'POST',
      headers: auth(s1.token),
      body: JSON.stringify({ title: '新名字' }),
    });
    await s1.close();

    const s2 = await start(dbPath);
    const detail = await (
      await fetch(`${s2.baseUrl}/v1/sessions/${session.id}`, { headers: auth(s2.token) })
    ).json();
    expect(detail.title).toBe('新名字');
    await s2.close();
    await rm(dir, { recursive: true, force: true });
  });

  it('落库失败不会把会话卡在 running', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'lane-e2e-'));
    const dbPath = join(dir, 'kernel.db');
    // 预置触发器：append 的 assistant（seq=2）写入即失败，模拟落库异常；
    // 客户端历史（seq=1）仍正常写，走的是运行结束后的异步写回路径。
    // 先用 provider 建表，再用原始 SQL 安装触发器。
    const setup = await openStore(dbPath);
    await setup.close();
    const raw = new DatabaseSync(dbPath);
    raw.exec(
      "CREATE TRIGGER fail_assistant BEFORE INSERT ON message WHEN NEW.seq >= 2 BEGIN SELECT RAISE(ABORT, 'forced'); END"
    );
    raw.close();

    const s = await start(dbPath);
    const session = await createSessionHttp(s.baseUrl, s.token);
    const first = await fetch(`${s.baseUrl}/v1/chat`, {
      method: 'POST',
      headers: { ...auth(s.token), 'content-type': 'application/json' },
      body: JSON.stringify({ sessionID: session.id, messages: [userMsg('hi')] }),
    });
    expect(first.status).toBe(200);
    await first.text();
    await new Promise((r) => setTimeout(r, 100)); // 等异步写回走完 catch/finally

    // 后续请求不再是 409：running/abort 已被 finally 清掉。
    const again = await fetch(`${s.baseUrl}/v1/chat`, {
      method: 'POST',
      headers: { ...auth(s.token), 'content-type': 'application/json' },
      body: JSON.stringify({ sessionID: session.id, messages: [userMsg('hi')] }),
    });
    expect(again.status).not.toBe(409);
    await again.text();

    await s.close();
    await rm(dir, { recursive: true, force: true });
  });
});

describe('分页与过滤', () => {
  it('会话列表 limit+cursor 分页不重复', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'lane-e2e-'));
    const dbPath = join(dir, 'kernel.db');
    const s = await start(dbPath);
    for (let i = 0; i < 3; i += 1) await createSessionHttp(s.baseUrl, s.token);

    const page1 = await (
      await fetch(`${s.baseUrl}/v1/sessions?limit=2`, { headers: auth(s.token) })
    ).json();
    expect(page1.data).toHaveLength(2);
    expect(typeof page1.next).toBe('string');

    const page2 = await (
      await fetch(`${s.baseUrl}/v1/sessions?limit=2&cursor=${encodeURIComponent(page1.next)}`, {
        headers: auth(s.token),
      })
    ).json();
    expect(page2.data).toHaveLength(1);
    expect(page2.next).toBeNull();

    const seen = [...page1.data, ...page2.data].map((x: any) => x.id);
    expect(new Set(seen).size).toBe(3);
    await s.close();
    await rm(dir, { recursive: true, force: true });
  });

  it('消息列表 limit+cursor 分页，页内按时间序', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'lane-e2e-'));
    const dbPath = join(dir, 'kernel.db');
    const store = await openStore(dbPath);
    const session = await store.createSession({ location: '/w', title: 'x' });
    for (const [i, text] of ['一', '二', '三'].entries()) {
      await store.appendMessage(session.id, userMsg(text, `m${i}`) as any);
    }
    await store.close();

    const s = await start(dbPath);
    const page1 = await (
      await fetch(`${s.baseUrl}/v1/sessions/${session.id}/messages?limit=2`, {
        headers: auth(s.token),
      })
    ).json();
    expect(page1.data.map((m: any) => m.id)).toEqual(['m1', 'm2']);
    expect(typeof page1.next).toBe('string');

    const page2 = await (
      await fetch(
        `${s.baseUrl}/v1/sessions/${session.id}/messages?limit=2&cursor=${encodeURIComponent(page1.next)}`,
        { headers: auth(s.token) }
      )
    ).json();
    expect(page2.data.map((m: any) => m.id)).toEqual(['m0']);
    expect(page2.next).toBeNull();
    await s.close();
    await rm(dir, { recursive: true, force: true });
  });

  it('默认排除归档，archived=1 只返回归档', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'lane-e2e-'));
    const dbPath = join(dir, 'kernel.db');
    const store = await openStore(dbPath);
    const active = await store.createSession({ location: '/w', title: 'active' });
    const archived = await store.createSession({ location: '/w', title: 'archived' });
    await store.close();
    const raw = new DatabaseSync(dbPath);
    raw.prepare('UPDATE session SET archived = ? WHERE id = ?').run(Date.now(), archived.id);
    raw.close();

    const s = await start(dbPath);
    const def = await (await fetch(`${s.baseUrl}/v1/sessions`, { headers: auth(s.token) })).json();
    expect(def.data.map((x: any) => x.id)).toEqual([active.id]);
    const arch = await (
      await fetch(`${s.baseUrl}/v1/sessions?archived=1`, { headers: auth(s.token) })
    ).json();
    expect(arch.data.map((x: any) => x.id)).toEqual([archived.id]);
    await s.close();
    await rm(dir, { recursive: true, force: true });
  });

  it('非法游标 → 400 invalid-request', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'lane-e2e-'));
    const dbPath = join(dir, 'kernel.db');
    const s = await start(dbPath);
    const session = await createSessionHttp(s.baseUrl, s.token);

    const sessions = await fetch(`${s.baseUrl}/v1/sessions?cursor=not-base64!!`, {
      headers: auth(s.token),
    });
    expect(sessions.status).toBe(400);
    expect(await sessions.json()).toMatchObject({ code: 'invalid-request' });

    const messages = await fetch(`${s.baseUrl}/v1/sessions/${session.id}/messages?cursor=bad`, {
      headers: auth(s.token),
    });
    expect(messages.status).toBe(400);
    expect(await messages.json()).toMatchObject({ code: 'invalid-request' });
    await s.close();
    await rm(dir, { recursive: true, force: true });
  });

  it('重启后 assistant 的 step 元数据仍在', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'lane-e2e-'));
    const dbPath = join(dir, 'kernel.db');
    const s1 = await start(dbPath);
    const session = await createSessionHttp(s1.baseUrl, s1.token);
    await chat(s1.baseUrl, s1.token, session.id, [userMsg('hi')]);
    const list = await waitForAssistant(s1.baseUrl, s1.token, session.id);
    const assistant = list.find((m) => m.role === 'assistant');
    expect(assistant.metadata.steps.length).toBeGreaterThan(0);
    await s1.close();

    const s2 = await start(dbPath);
    const again = await getMessages(s2.baseUrl, s2.token, session.id);
    const restored = again.find((m) => m.role === 'assistant');
    expect(restored.metadata.steps.length).toBeGreaterThan(0);
    await s2.close();
    await rm(dir, { recursive: true, force: true });
  });

  it('messages 超过 500 条 → 400 invalid-request', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'lane-e2e-'));
    const dbPath = join(dir, 'kernel.db');
    const s = await start(dbPath);
    const session = await createSessionHttp(s.baseUrl, s.token);
    const many = Array.from({ length: 501 }, (_, i) => userMsg('x', `u${i}`));

    const res = await fetch(`${s.baseUrl}/v1/chat`, {
      method: 'POST',
      headers: { ...auth(s.token), 'content-type': 'application/json' },
      body: JSON.stringify({ sessionID: session.id, messages: many }),
    });
    expect(res.status).toBe(400);
    expect(JSON.parse(await res.text())).toMatchObject({ code: 'invalid-request' });
    await s.close();
    await rm(dir, { recursive: true, force: true });
  });
});
