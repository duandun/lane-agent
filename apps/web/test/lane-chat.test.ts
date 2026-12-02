import { afterEach, describe, expect, it } from 'vitest';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { DefaultChatTransport, type UIMessage } from 'ai';
import { createLaneChatTransport } from '@core/hooks/useLaneChat';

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

async function startMock(handler: (req: IncomingMessage, res: ServerResponse) => void) {
  const calls: Array<{
    method: string;
    url: string;
    body: string;
    auth: string;
    contentType: string;
  }> = [];
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const c of req) body += c;
    calls.push({
      method: req.method!,
      url: req.url!,
      body,
      auth: String(req.headers.authorization ?? ''),
      contentType: String(req.headers['content-type'] ?? ''),
    });
    handler(req, res);
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, () => resolve()));
  return { baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, calls };
}

const userMessage: UIMessage = {
  id: 'm1',
  role: 'user',
  parts: [{ type: 'text', text: '你好' }],
};

describe('Lane 聊天 transport', () => {
  it('返回 DefaultChatTransport 实例', () => {
    const transport = createLaneChatTransport({
      baseUrl: 'http://127.0.0.1:1',
      token: 'tok',
      sessionID: 's1',
    });
    expect(transport).toBeInstanceOf(DefaultChatTransport);
  });

  it('POST /v1/chat，带 Bearer 鉴权、JSON body、sessionID 与 messages', async () => {
    const { baseUrl, calls } = await startMock((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write('data: {"type":"start"}\n\n');
      res.end();
    });
    // baseUrl 末尾带斜杠也要拼出单斜杠路径。
    const transport = createLaneChatTransport({
      baseUrl: `${baseUrl}/`,
      token: 'tok',
      sessionID: 's1',
    });
    const stream = await transport.sendMessages({
      trigger: 'submit-message',
      chatId: 's1',
      messageId: undefined,
      messages: [userMessage],
      abortSignal: undefined,
    });
    await stream.cancel();

    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      method: 'POST',
      url: '/v1/chat',
      auth: 'Bearer tok',
    });
    expect(calls[0].contentType).toContain('application/json');
    const body = JSON.parse(calls[0].body);
    expect(body.sessionID).toBe('s1');
    expect(body.messages).toEqual([userMessage]);
  });

  it('getRequest 的字段合并进 body，messages 仍由 useChat 提供', async () => {
    const { baseUrl, calls } = await startMock((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write('data: {"type":"start"}\n\n');
      res.end();
    });
    const transport = createLaneChatTransport({
      baseUrl,
      token: 'tok',
      sessionID: 's1',
      getRequest: () => ({
        model: { providerID: 'p', id: 'm' },
        agent: 'build',
        skills: ['demo'],
        truncateAfter: 'u1',
      }),
    });
    const stream = await transport.sendMessages({
      trigger: 'submit-message',
      chatId: 's1',
      messageId: undefined,
      messages: [userMessage],
      abortSignal: undefined,
    });
    await stream.cancel();
    const body = JSON.parse(calls[0].body);
    expect(body).toMatchObject({
      sessionID: 's1',
      messages: [userMessage],
      model: { providerID: 'p', id: 'm' },
      agent: 'build',
      skills: ['demo'],
      truncateAfter: 'u1',
    });
  });
});
