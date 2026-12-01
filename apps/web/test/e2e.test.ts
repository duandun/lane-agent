import { describe, expect, it } from 'vitest';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MockLanguageModelV4 } from 'ai/test';
import { createLaneServer, issueToken } from '@lane/kernel';
import { createLaneClient } from '@core/lib/laneClient';
import { EVENT, type LaneEvent } from '@lane/lane-protocol';

const usage = () => ({ inputTokens: { total: 1 }, outputTokens: { total: 1 } });

// 规范 v4 流：delta 前补 start、finish 前补 end，缺失 finish 时按 tool-call 自动补齐。
// 没有 finish（带 usage）时 AI SDK 视为流被中断，不会执行工具。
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
const textDelta = (delta: string, id = 't1') => ({ type: 'text-delta', id, delta });
const finish = () => ({
  type: 'finish',
  finishReason: { unified: 'stop', raw: 'stop' },
  usage: usage(),
});

describe('端到端闭环', () => {
  it('create → prompt → 权限审批 → 工具执行 → 文本 → 完成，消息可重建', async () => {
    const root = await mkdtemp(join(tmpdir(), 'lane-'));
    const { token } = issueToken(60_000);
    const model = mockModel([
      [toolCall('write', { path: 'out.txt', content: 'done' })],
      [textDelta('完成'), finish()],
    ]);
    const app = createLaneServer({ root, token, model });
    const server: Server = app.listen(0);
    await new Promise((r) => server.once('listening', r));
    const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const client = createLaneClient({ baseUrl, token });

    const events: LaneEvent[] = [];
    const ac = new AbortController();
    // 订阅并自动批准权限请求；abort 后生成器会抛 AbortError，这里吞掉。
    const sub = (async () => {
      try {
        for await (const e of client.event.subscribe(ac.signal)) {
          events.push(e);
          if (e.type === EVENT.PermissionAsked) {
            await client.permission.reply((e.data as { id: string }).id, 'allow');
          }
        }
      } catch {
        // 收尾时机主动 abort，属于正常结束
      }
    })();
    // 等 SSE 连接建立（fetch 在响应头 flush 后 resolve，留一点余量）。
    await new Promise((r) => setTimeout(r, 50));

    try {
      const session = await client.session.create({});

      await client.session.prompt(session.id, '写文件');

      // 等一轮结束
      const deadline = Date.now() + 8000;
      while (!events.some((e) => e.type === EVENT.TurnSucceeded) && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 50));
      }

      const types = events.map((e) => e.type);
      for (const t of [
        EVENT.TurnStarted,
        EVENT.PermissionAsked,
        EVENT.ToolSucceeded,
        EVENT.TurnSucceeded,
      ]) {
        expect(types).toContain(t);
      }

      const messages = await client.session.messages(session.id);
      // 过渡：服务端仍是旧消息形状，任务 2 改为 UIMessage 后改用 role 断言。
      const legacy = messages.data as unknown as Array<{ type: string }>;
      expect(legacy.some((m) => m.type === 'user')).toBe(true);
      expect(legacy.some((m) => m.type === 'assistant')).toBe(true);
      expect(await readFile(join(root, 'out.txt'), 'utf8')).toBe('done');
    } finally {
      // 先断开 SSE 订阅，再关服务器，否则 sub / close 会一直挂着。
      ac.abort();
      await sub;
      server.closeAllConnections();
      await new Promise<void>((r) => server.close(() => r()));
    }
  });
});
