import { afterEach, describe, expect, it } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { MockLanguageModelV4 } from 'ai/test';
import type { LanePlugin } from '@lane/lane-plugin';
import { createLaneServer, issueToken } from '../src/server';

const pluginPath = fileURLToPath(
  new URL('../../../examples/domain-plugin/dist/plugin.js', import.meta.url)
);
const rendererPath = fileURLToPath(
  new URL('../../../examples/domain-plugin/dist/renderer.js', import.meta.url)
);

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

const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
const usage = () => ({ inputTokens: { total: 1 }, outputTokens: { total: 1 } });

function mockModel(steps: unknown[][]): MockLanguageModelV4 {
  let index = 0;
  return new MockLanguageModelV4({
    provider: 'test',
    modelId: 'm',
    doStream: async () =>
      ({
        stream: new ReadableStream({
          start(controller) {
            const step = (steps[Math.min(index++, steps.length - 1)] ?? []) as any[];
            const open = new Set<string>();
            for (const part of step) {
              if (part.type === 'text-start') open.add(part.id);
              if (part.type === 'text-delta' && !open.has(part.id)) {
                open.add(part.id);
                controller.enqueue({ type: 'text-start', id: part.id });
              }
              if (part.type === 'text-end') open.delete(part.id);
              controller.enqueue(part);
            }
            for (const id of open) controller.enqueue({ type: 'text-end', id });
            if (!step.some((part) => part.type === 'finish')) {
              const sawToolCall = step.some((part) => part.type === 'tool-call');
              controller.enqueue({
                type: 'finish',
                finishReason: { unified: sawToolCall ? 'tool-calls' : 'stop', raw: undefined },
                usage: usage(),
              });
            }
            controller.close();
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
const textDelta = (delta: string) => ({ type: 'text-delta', id: 't1', delta });
const finish = () => ({
  type: 'finish',
  finishReason: { unified: 'stop', raw: 'stop' },
  usage: usage(),
});
const userMsg = (text: string) => ({
  id: 'u1',
  role: 'user',
  parts: [{ type: 'text', text }],
});

async function waitForMessages(
  baseUrl: string,
  token: string,
  id: string,
  pred: (list: any[]) => boolean
): Promise<any[]> {
  const deadline = Date.now() + 3000;
  while (Date.now() < deadline) {
    const res = await fetch(`${baseUrl}/v1/sessions/${id}/messages`, { headers: auth(token) });
    const list = (await res.json()).data;
    if (pred(list)) return list;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error('等待消息超时');
}

describe('domain 示例插件', () => {
  it('从 entries 加载，工具执行后描述符落库并可重放', async () => {
    const root = await mkdtemp(join(tmpdir(), 'lane-domain-plugin-'));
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
        plugins: {
          entries: [{ module: pluginPath, renderer: rendererPath }],
        },
      })
    );

    const model = mockModel([
      [toolCall('todo_add', { title: 'Buy milk' })],
      [textDelta('done'), finish()],
      [toolCall('todo_clear', {}, 'c2')],
      [textDelta('cleared'), finish()],
    ]);
    const modelPlugin: LanePlugin = {
      manifest: {
        id: 'test.domain.model',
        version: '0.1.0',
        apiVersion: '1',
        kinds: ['model'],
        permissions: [],
      },
      setup(ctx) {
        ctx.models.register({
          id: 'test-adapter',
          supports: () => true,
          create: () => model as any,
        });
      },
    };

    const { token } = issueToken(60_000);
    const app = await createLaneServer({
      token,
      databasePath: join(root, 'lane.db'),
      configPath,
      defaultLocation: root,
      plugins: [modelPlugin],
    });
    const server = app.listen(0);
    servers.push(server);
    await new Promise((resolve) => server.once('listening', resolve));
    const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    const session = await (
      await fetch(`${baseUrl}/v1/sessions`, {
        method: 'POST',
        headers: auth(token),
        body: '{}',
      })
    ).json();
    await fetch(`${baseUrl}/v1/chat`, {
      method: 'POST',
      headers: { ...auth(token), 'content-type': 'application/json' },
      body: JSON.stringify({ sessionID: session.id, messages: [userMsg('add todo')] }),
    });

    const messages = await waitForMessages(baseUrl, token, session.id, (list) =>
      list.some(
        (message) =>
          message.role === 'assistant' &&
          message.parts?.some(
            (part: any) =>
              part.type === 'tool-todo_add' &&
              part.state === 'output-available' &&
              part.toolMetadata?.laneViews?.length
          )
      )
    );
    const part = messages
      .flatMap((message) => message.parts ?? [])
      .find((item: any) => item.type === 'tool-todo_add');
    expect(part.toolMetadata.laneViews).toEqual([
      { kind: 'todo-card', version: 1, props: { title: 'Buy milk', done: false, total: 1 } },
    ]);

    const diagnostics = await (
      await fetch(`${baseUrl}/v1/plugins`, { headers: auth(token) })
    ).json();
    const source = diagnostics.sources.find((item: any) => item.id === 'lane.example.todo');
    expect(source).toMatchObject({
      status: 'loaded',
      rendererUrl: '/v1/plugins/lane.example.todo/renderer',
    });
    const renderer = await fetch(`${baseUrl}${source.rendererUrl}`, { headers: auth(token) });
    expect(renderer.status).toBe(200);
    expect(await renderer.text()).toContain('todo-card');

    // 示例插件用 id=permission-mode 覆盖内置策略：workspace 下 todo_clear 仍需审批。
    const clear = await fetch(`${baseUrl}/v1/chat`, {
      method: 'POST',
      headers: { ...auth(token), 'content-type': 'application/json' },
      body: JSON.stringify({
        sessionID: session.id,
        messages: [{ id: 'u2', role: 'user', parts: [{ type: 'text', text: 'clear todos' }] }],
        permissionMode: 'workspace',
      }),
    });
    expect(await clear.text()).toContain('tool-approval-request');
  });

  it('示例策略保留内置规则并额外保护 todo_clear', async () => {
    const mod = (await import(pathToFileURL(pluginPath).href)) as {
      default: LanePlugin;
    };
    const policies: Array<{
      id: string;
      requiresApproval: (
        tool: { name: string; requiresPermission: boolean },
        context: { permissionMode: 'read-only' | 'workspace' | 'full' }
      ) => boolean;
    }> = [];
    mod.default.setup(
      {
        policy: {
          register: (policy: unknown) => {
            policies.push(policy as any);
            return () => {};
          },
        },
        views: { register: () => () => {} },
        tools: { register: () => () => {} },
      } as any,
      undefined
    );

    const policy = policies.find((item) => item.id === 'permission-mode');
    expect(policy).toBeDefined();
    expect(
      policy!.requiresApproval(
        { name: 'todo_clear', requiresPermission: true },
        { permissionMode: 'workspace' }
      )
    ).toBe(true);
    expect(
      policy!.requiresApproval(
        { name: 'write', requiresPermission: true },
        { permissionMode: 'workspace' }
      )
    ).toBe(false);
    expect(
      policy!.requiresApproval(
        { name: 'bash', requiresPermission: true },
        { permissionMode: 'workspace' }
      )
    ).toBe(true);
    expect(
      policy!.requiresApproval(
        { name: 'todo_clear', requiresPermission: true },
        { permissionMode: 'full' }
      )
    ).toBe(false);
  });
});
