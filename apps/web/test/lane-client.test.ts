import { afterEach, describe, expect, it } from 'vitest';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createLaneClient, LaneClientError } from '@core/lib/laneClient';
import { encodeEvent, type LaneEvent } from '@lane/lane-protocol';

type Handler = (req: IncomingMessage, res: ServerResponse, body: string) => void | Promise<void>;

const servers: Server[] = [];

afterEach(async () => {
  // 先断开 keep-alive 连接，close 回调才能及时返回。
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

async function startMock(handler: Handler) {
  const calls: Array<{ method: string; url: string; body: string; auth: string }> = [];
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const c of req) body += c;
    calls.push({
      method: req.method!,
      url: req.url!,
      body,
      auth: String(req.headers.authorization ?? ''),
    });
    await handler(req, res, body);
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, () => resolve()));
  return { server, baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, calls };
}

const json = (res: ServerResponse, status: number, data: unknown) => {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(data));
};

describe('错误分类', () => {
  it('401 body 解析为 auth 分类的 LaneClientError', async () => {
    const { baseUrl } = await startMock((_req, res) =>
      json(res, 401, { code: 'auth', message: 'bad', retryable: false })
    );
    const client = createLaneClient({ baseUrl, token: 't' });
    await expect(client.session.list()).rejects.toBeInstanceOf(LaneClientError);
    await expect(client.session.list()).rejects.toMatchObject({ code: 'auth', retryable: false });
  });
});

describe('请求拼装', () => {
  it('prompt 与 permission.reply 拼正确的 URL、鉴权头与 body', async () => {
    const { baseUrl, calls } = await startMock((_req, res) => json(res, 200, { ok: true }));
    const client = createLaneClient({ baseUrl, token: 'tok' });
    await client.session.prompt('s1', 'hi');
    await client.permission.reply('p1', 'deny');
    expect(calls[0]).toMatchObject({
      method: 'POST',
      url: '/v1/sessions/s1/prompt',
      body: '{"text":"hi"}',
      auth: 'Bearer tok',
    });
    expect(calls[1]).toMatchObject({
      method: 'POST',
      url: '/v1/permissions/p1',
      body: '{"decision":"deny"}',
    });
  });
});

describe('SSE 订阅', () => {
  it('按序 yield 事件并按 seq 去重', async () => {
    const e1 = encodeEvent({
      id: 'a',
      seq: 1,
      created: 1,
      type: 'text.delta',
      data: { delta: 'a' },
    });
    const e2 = encodeEvent({
      id: 'b',
      seq: 2,
      created: 2,
      type: 'text.delta',
      data: { delta: 'b' },
    });
    const { baseUrl } = await startMock((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
      res.write(e1);
      res.write(e1); // 重复 seq，应被丢弃
      res.write(e2);
      res.end();
    });
    const client = createLaneClient({ baseUrl, token: 't' });
    const got: LaneEvent[] = [];
    for await (const e of client.event.subscribe()) got.push(e);
    expect(got.map((e) => e.id)).toEqual(['a', 'b']);
  });

  it('重订阅携带 Last-Event-ID 并丢弃服务端回放', async () => {
    const e1 = encodeEvent({
      id: 'a',
      seq: 1,
      created: 1,
      type: 'text.delta',
      data: { delta: 'a' },
    });
    const e2 = encodeEvent({
      id: 'b',
      seq: 2,
      created: 2,
      type: 'text.delta',
      data: { delta: 'b' },
    });
    const received: string[] = [];
    let subscribes = 0;
    const { baseUrl } = await startMock((req, res) => {
      received.push(String(req.headers['last-event-id'] ?? ''));
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
      res.write(subscribes++ === 0 ? e1 : e1 + e2); // 第二次模拟服务端回放旧事件
      res.end();
    });
    const client = createLaneClient({ baseUrl, token: 't' });
    const first: LaneEvent[] = [];
    for await (const e of client.event.subscribe()) first.push(e);
    const second: LaneEvent[] = [];
    for await (const e of client.event.subscribe()) second.push(e);
    expect(first.map((e) => e.id)).toEqual(['a']);
    expect(received).toEqual(['', 'a']);
    expect(second.map((e) => e.id)).toEqual(['b']);
  });
});
