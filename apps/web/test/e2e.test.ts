import { describe, expect, it } from 'vitest';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MockLanguageModelV4 } from 'ai/test';
import { createLaneServer, issueToken } from '@lane/kernel';
import { createLaneClient } from '@lane/lane-client';

const usage = () => ({ inputTokens: { total: 1 }, outputTokens: { total: 1 } });

// 规范 v4 流：delta 前补 start、finish 前补 end，缺失 finish 时按 tool-call 自动补齐。
function mockModel(steps: any[][]): MockLanguageModelV4 {
  let i = 0;
  return new MockLanguageModelV4({
    provider: 'test',
    modelId: 'm',
    doStream: async () =>
      ({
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
      }) as any,
  });
}

const toolCall = (toolName: string, input: unknown, id = 'c1') => ({
  type: 'tool-call',
  toolCallId: id,
  toolName,
  input: JSON.stringify(input),
});
const jsonReply = (message: string, id = 't1') => ({
  type: 'text-delta',
  id,
  delta: message,
});

const chat = async (baseUrl: string, token: string, sessionId: string, messages: unknown[]) => {
  const res = await fetch(`${baseUrl}/v1/chat`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ sessionID: sessionId, messages }),
  });
  return { status: res.status, body: await res.text() };
};

describe('端到端闭环', () => {
  it('chat → 审批 → 工具执行 → 文本 → 完成，消息可重建', async () => {
    const root = await mkdtemp(join(tmpdir(), 'lane-'));
    const { token } = issueToken(60_000);
    const model = mockModel([
      [toolCall('write', { path: 'out.txt', content: 'done' })],
      [jsonReply('完成')],
    ]);
    const configPath = join(root, 'lane.json');
    await writeFile(
      configPath,
      JSON.stringify({
        providers: {
          test: {
            package: 'openai-compatible',
            settings: { baseURL: 'http://test', apiKey: 'k' },
            models: { m: {} },
          },
        },
        model: 'test/m',
      })
    );
    const app = await createLaneServer({
      token,
      databasePath: join(root, 'kernel.db'),
      configPath,
      defaultLocation: root,
      plugins: [
        {
          manifest: {
            id: 'test.model',
            version: '0.1.0',
            apiVersion: '1',
            kinds: ['model'],
            permissions: [],
          },
          setup(ctx: any) {
            ctx.models.register({
              id: 'test-adapter',
              supports: () => true,
              create: () => model as any,
            });
          },
        },
      ],
    });
    const server: Server = app.listen(0);
    await new Promise((r) => server.once('listening', r));
    const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const client = createLaneClient({ baseUrl, token });

    try {
      const session = await client.session.create({});
      const user = { id: 'u1', role: 'user', parts: [{ type: 'text', text: '写文件' }] };

      // 首轮：write 停在 approval-requested，文件未写。
      const first = await chat(baseUrl, token, session.id, [user]);
      expect(first.status).toBe(200);
      expect(first.body).toContain('tool-approval-request');
      await expect(readFile(join(root, 'out.txt'))).rejects.toThrow();

      // 取回服务端折叠的 assistant 消息，补批准响应后重发。
      const deadline = Date.now() + 3000;
      let assistant: any;
      while (Date.now() < deadline) {
        const msgs = await client.session.messages(session.id);
        assistant = msgs.data.find(
          (m) =>
            m.role === 'assistant' && m.parts?.some((p: any) => p.state === 'approval-requested')
        );
        if (assistant) break;
        await new Promise((r) => setTimeout(r, 20));
      }
      expect(assistant).toBeDefined();
      const part = assistant.parts.find((p: any) => p.state === 'approval-requested');
      part.state = 'approval-responded';
      part.approval = { ...part.approval, approved: true };

      const second = await chat(baseUrl, token, session.id, [user, assistant]);
      expect(second.status).toBe(200);
      expect(second.body).toContain('完成');

      // 工具执行写文件，消息可重建。
      expect(await readFile(join(root, 'out.txt'), 'utf8')).toBe('done');
      const msgs = await client.session.messages(session.id);
      expect(msgs.data.some((m) => m.role === 'user')).toBe(true);
      expect(msgs.data.some((m) => m.role === 'assistant')).toBe(true);
    } finally {
      server.closeAllConnections();
      await new Promise<void>((r) => server.close(() => r()));
    }
  });
});
