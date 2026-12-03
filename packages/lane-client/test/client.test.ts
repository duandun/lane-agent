import { afterEach, describe, expect, it } from 'vitest';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createLaneClient, LaneClientError } from '../src/client';
import { toBase64 } from '../src/http';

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

describe('M3 资源', () => {
  it('session/messages/models/agents/skills 的 URL 与 query', async () => {
    const { baseUrl, calls } = await startMock((_req, res) =>
      json(res, 200, { data: [], next: null })
    );
    const client = createLaneClient({ baseUrl, token: 't' });
    await client.session.list({ location: '/w', limit: 30, cursor: 'c', archived: false });
    await client.session.messages('s1', { limit: 200 });
    await client.model.list({ location: '/w' });
    await client.agent.list({ location: '/w' });
    await client.skill.list({ location: '/w' });
    expect(calls.map((call) => `${call.method} ${call.url}`)).toEqual([
      'GET /v1/sessions?location=%2Fw&limit=30&cursor=c&archived=false',
      'GET /v1/sessions/s1/messages?limit=200',
      'GET /v1/models?location=%2Fw',
      'GET /v1/agents?location=%2Fw',
      'GET /v1/skills?location=%2Fw',
    ]);
  });

  it('files/locations/generate/forms/health 的请求体', async () => {
    const { baseUrl, calls } = await startMock((req, res) => {
      if (req.url?.startsWith('/v1/files') && req.method === 'GET') {
        return json(res, 200, { content: 'x' });
      }
      if (req.url?.startsWith('/v1/locations')) return json(res, 200, { location: '/w' });
      if (req.url?.startsWith('/v1/generate')) return json(res, 200, { text: 't' });
      if (req.url?.includes('/forms/')) return json(res, 200, { ok: true });
      return json(res, 200, { version: '0.1.0', capabilities: [] });
    });
    const client = createLaneClient({ baseUrl, token: 't' });
    await client.file.read({ location: '/w', path: '.lane/lane.json' });
    await client.file.write({ location: '/w', path: 'a.txt', content: 'x' });
    await client.location.resolve('/w/../w');
    await client.generate.text({ location: '/w', prompt: '写', agent: 'build' });
    await client.form.reply('s1', 'f1', { formID: 'f1', answer: { q0: 'x' } });
    await client.health();
    expect(calls.map((call) => `${call.method} ${call.url}`)).toEqual([
      'GET /v1/files?location=%2Fw&path=.lane%2Flane.json',
      'POST /v1/files?location=%2Fw&path=a.txt',
      'GET /v1/locations/resolve?path=%2Fw%2F..%2Fw',
      'POST /v1/generate?location=%2Fw',
      'POST /v1/sessions/s1/forms/f1/reply',
      'GET /v1/health',
    ]);
    expect(calls[1].body).toBe('{"content":"x"}');
    expect(JSON.parse(calls[3].body)).toEqual({ prompt: '写', agent: 'build' });
    expect(JSON.parse(calls[4].body)).toEqual({ formID: 'f1', answer: { q0: 'x' } });
  });
});

describe('toBase64', () => {
  it('与 Buffer 编码一致', () => {
    for (const bytes of [[], [0], [255], [1, 2, 3], [0, 128, 255, 1, 2, 3, 4]]) {
      expect(toBase64(new Uint8Array(bytes))).toBe(Buffer.from(bytes).toString('base64'));
    }
  });
});

describe('配置/文件/技能/info', () => {
  it('config/files/skills/info 的 URL 与请求体', async () => {
    const { baseUrl, calls } = await startMock((_req, res) => json(res, 200, {}));
    const client = createLaneClient({ baseUrl, token: 't' });
    await client.config.read({ location: '/w', layer: 'global' });
    await client.config.putModel({
      providerID: 'p',
      modelID: 'm',
      provider: { settings: { baseURL: 'https://x' } },
      model: { name: 'M' },
    });
    await client.file.list({ location: '/w', dir: 'src' });
    await client.file.writeBytes({ location: '/w', path: 'a.bin', data: new Uint8Array([1, 2]) });
    await client.skill.save({ name: 'demo', description: 'd', body: 'b' });
    await client.info();
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([
      'GET /v1/config?location=%2Fw&layer=global',
      'PUT /v1/config/models/p/m',
      'GET /v1/files/list?location=%2Fw&dir=src',
      'POST /v1/files/bytes?location=%2Fw&path=a.bin',
      'POST /v1/skills',
      'GET /v1/info',
    ]);
    expect(JSON.parse(calls[1].body)).toMatchObject({ model: { name: 'M' } });
    expect(JSON.parse(calls[3].body)).toEqual({ data: 'AQI=' });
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
