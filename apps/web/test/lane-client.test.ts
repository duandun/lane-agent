import { afterEach, describe, expect, it } from 'vitest';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createLaneClient, LaneClientError } from '@core/lib/laneClient';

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
  it('session 与 model 方法拼正确的 URL、鉴权头与 body', async () => {
    const { baseUrl, calls } = await startMock((_req, res) => json(res, 200, { ok: true }));
    const client = createLaneClient({ baseUrl, token: 'tok' });
    await client.session.create({ title: '新会话' });
    await client.session.interrupt('s1');
    await client.session.update('s1', { title: '改' });
    await client.session.messages('s1');
    await client.model.list();
    expect(calls[0]).toMatchObject({
      method: 'POST',
      url: '/v1/sessions',
      body: '{"title":"新会话"}',
      auth: 'Bearer tok',
    });
    expect(calls[1]).toMatchObject({ method: 'POST', url: '/v1/sessions/s1/interrupt' });
    expect(calls[2]).toMatchObject({
      method: 'POST',
      url: '/v1/sessions/s1',
      body: '{"title":"改"}',
    });
    expect(calls[3]).toMatchObject({ method: 'GET', url: '/v1/sessions/s1/messages' });
    expect(calls[4]).toMatchObject({ method: 'GET', url: '/v1/models' });
  });
});
