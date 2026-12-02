# Lane 内核替换 M1 实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 用 AI SDK 实现 Lane 内核 + 自有客户端协议 + LaneClient，跑通「文本 + read/write/bash/grep/glob + 权限审批 + abort」的最小单会话闭环，替换 spike 的一次性验证。

**Architecture:** 三个零耦合单元——`@lane/lane-protocol`（纯类型 + SSE 编解码，零依赖，客户端与内核共享）、`@lane/kernel`（AI SDK agent 循环 + HTTP/SSE server + 权限桥 + 静态模型表）、`apps/web` 的 `LaneClient`（fetch + SSE 消费）。M1 用独立 `node` 进程跑内核；`useChatSession` 与 Electron 内嵌留到 M3/M4。

**Tech Stack:** bun workspaces · TypeScript ESM · `ai@^7`（`streamText`/`tool`/`MockLanguageModelV4`）· `@ai-sdk/openai-compatible` · `zod` · `fast-glob` · `express@^5.3.0` + `@types/express`（server 与 apps/server 版本一致）· vitest（根已配）

**Spec:** `docs/superpowers/specs/2026-12-01-kernel-replacement-design.md`

## Global Constraints

- 协议走 `/v1` 前缀；事件必带 `id` + `seq` + `created`。
- 鉴权用 Bearer token（本地随机生成，内存持有，支持过期）。
- `@lane/lane-protocol` 必须**零运行时依赖**（不得把 AI SDK 拖进浏览器 bundle）。
- 注释与 UI 文案用中文；Prettier（单引号、100 列、ES5 trailing comma）。
- 新包放 `packages/*`（bun workspaces 已含该 glob）；测试文件 `*.test.ts`，由根 vitest 跑。
- M1 不 import 任何 `@opencode/*`；新代码类型来自 `@lane/lane-protocol`。
- **跨平台**：命令执行经 `ShellRunner`（Linux/macOS `sh -c`，Windows `pwsh`/`cmd`），不写死 `/bin/sh`；路径校验用 `resolveWithin`（`node:path` 规范化 + 大小写归一，正确处理盘符与反斜杠）；测试路径用 `path.join`/`path.resolve` 构造，不写死 `/` 分隔符。

## Review Focus

1. **SSE 粘包/半包**：一个 TCP chunk 里多个事件、或一个事件被拆到多个 chunk，解码器必须不丢、不重复、不截断。
2. **事件顺序与断线续传**：事件 `seq` 单调递增；`Last-Event-ID` 能续上；客户端丢弃 `seq <= last` 的重复事件。
3. **路径越界（跨平台）**：read/write 的目标路径、bash 的 cwd、grep/glob 的搜索根都必须落在工作区根内，`../` 与绝对路径被拒绝；Windows 上大小写不敏感、反斜杠分隔、盘符都要按 `node:path` 语义校验（`C:\Foo` 与 `c:\foo` 视为同一路径）。
4. **鉴权与权限审批**：无/错/过期 token 一律 401；read/grep/glob 免审批，write/bash 必须经 `permission.asked → reply` 才能执行，拒绝则 `tool.failed` 且不落盘。
5. **错误分类**：上游模型错误标 `retryable` 且归 `upstream`；客户端坏请求归 `invalid-request`；未知异常归 `internal` 且不把堆栈回给客户端。

---

### Task 1: `@lane/lane-protocol` 协议包

**Files:**
- Create: `packages/lane-protocol/package.json`
- Create: `packages/lane-protocol/src/types.ts`
- Create: `packages/lane-protocol/src/events.ts`
- Create: `packages/lane-protocol/src/sse.ts`
- Create: `packages/lane-protocol/src/error.ts`
- Create: `packages/lane-protocol/src/index.ts`
- Test: `packages/lane-protocol/test/sse.test.ts`

**Interfaces:**
- Consumes: 无（零依赖）
- Produces（Task 2/3/4 依赖）:
  - `export type LaneEvent<T = unknown> = { id: string; seq: number; created: number; type: string; data: T }`
  - `export type SessionInfo = { id: string; title: string; createdAt: number; updatedAt: number; location: string }`
  - `export type LaneMessage = LaneUserMessage | LaneAssistantMessage`（assistant 的 `parts` 含 text / reasoning / tool 三种，每种带 `time`）
  - `export type PermissionRequest = { id: string; toolName: string; input: unknown }`
  - `export type LaneErrorBody = { code: 'auth' | 'quota' | 'workspace' | 'upstream' | 'invalid-request' | 'not-found' | 'internal'; message: string; retryable: boolean }`
  - `export const EVENT = { TurnStarted: 'turn.started', TurnSucceeded: 'turn.succeeded', TurnFailed: 'turn.failed', TurnInterrupted: 'turn.interrupted', TextStarted: 'text.started', TextDelta: 'text.delta', TextEnded: 'text.ended', ReasoningStarted: 'reasoning.started', ReasoningDelta: 'reasoning.delta', ReasoningEnded: 'reasoning.ended', ToolStarted: 'tool.started', ToolCalled: 'tool.called', ToolSucceeded: 'tool.succeeded', ToolFailed: 'tool.failed', StepStarted: 'step.started', StepEnded: 'step.ended', PermissionAsked: 'permission.asked' } as const`
  - `export function encodeEvent(event: LaneEvent): string` —— 产出 `data: <json>\n\n`
  - `export function createEventDecoder(): { push(chunk: string): LaneEvent[] }` —— 同步缓冲，跨 chunk 粘包/半包正确

- [ ] **Step 1: 写失败测试** `packages/lane-protocol/test/sse.test.ts`

```ts
import { describe, expect, it } from 'vitest';
import { createEventDecoder, encodeEvent, type LaneEvent } from '@lane/lane-protocol';

const ev = (over: Partial<LaneEvent> = {}): LaneEvent => ({
  id: 'e1', seq: 1, created: 1700000000000, type: 'text.delta', data: { delta: 'hi' }, ...over,
});

describe('encodeEvent', () => {
  it('序列化为单条 data 帧，以 \\n\\n 结尾', () => {
    const frame = encodeEvent(ev());
    expect(frame.startsWith('data: ')).toBe(true);
    expect(frame.endsWith('\n\n')).toBe(true);
    expect(JSON.parse(frame.slice('data: '.length).trim())).toEqual(ev());
  });
});

describe('createEventDecoder', () => {
  it('完整帧一次 push 即返回一个事件', () => {
    const dec = createEventDecoder();
    const out = dec.push(encodeEvent(ev()));
    expect(out).toHaveLength(1);
    expect(out[0]).toEqual(ev());
  });

  it('半包：帧拆两段，第一段返回空，第二段返回完整事件', () => {
    const dec = createEventDecoder();
    const frame = encodeEvent(ev());
    const cut = Math.floor(frame.length / 2);
    expect(dec.push(frame.slice(0, cut))).toEqual([]);
    const out = dec.push(frame.slice(cut));
    expect(out).toHaveLength(1);
    expect(out[0]).toEqual(ev());
  });

  it('粘包：一个 chunk 含两帧，按序返回两个事件', () => {
    const dec = createEventDecoder();
    const a = encodeEvent(ev({ id: 'a', seq: 1 }));
    const b = encodeEvent(ev({ id: 'b', seq: 2 }));
    const out = dec.push(a + b);
    expect(out.map((e) => e.id)).toEqual(['a', 'b']);
  });

  it('忽略注释行与多余空行', () => {
    const dec = createEventDecoder();
    const out = dec.push(': keepalive\n\n' + encodeEvent(ev()) + '\n\n');
    expect(out.map((e) => e.id)).toEqual(['e1']);
  });

  it('事件字段在解码后完整保留', () => {
    const dec = createEventDecoder();
    const out = dec.push(encodeEvent(ev({ id: 'x', seq: 7, type: 'tool.succeeded', data: { ok: true } })));
    expect(out[0]).toEqual({ id: 'x', seq: 7, created: 1700000000000, type: 'tool.succeeded', data: { ok: true } });
  });
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `bun run test -- packages/lane-protocol/test/sse.test.ts`
Expected: FAIL（模块不存在 / 函数未导出）

- [ ] **Step 3: 实现 `encodeEvent` 与 `createEventDecoder` 于 `sse.ts`，类型落 `types.ts`/`events.ts`/`error.ts`，`index.ts` 汇总导出**

`createEventDecoder` 用内部字符串缓冲 + 按 `\n\n` 切帧 + 逐行找 `data:`；非 `data:` 行忽略。`package.json` 的 `exports` 指向 `./src/index.ts`。

- [ ] **Step 4: 跑测试确认通过**

Run: `bun run test -- packages/lane-protocol/test/sse.test.ts`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add packages/lane-protocol
git commit -m "feat(kernel): 新增 lane-protocol 协议包与 SSE 编解码"
```

---

### Task 2: 内核 agent 循环（纯逻辑，mock 模型可测）

**Files:**
- Create: `packages/kernel/package.json`（依赖 `@lane/lane-protocol`、`ai@^7`、`@ai-sdk/openai-compatible`、`zod`、`fast-glob`）
- Create: `packages/kernel/src/tools.ts`
- Create: `packages/kernel/src/agent.ts`
- Test: `packages/kernel/test/agent.test.ts`

**Interfaces:**
- Consumes: `LaneEvent`、`EVENT`、`PermissionRequest`（Task 1）
- Produces（Task 3 依赖）:
  - `export type KernelTool = { name: string; description: string; schema: z.ZodType; requiresPermission: boolean; execute(input: unknown): Promise<unknown> }`
  - `export function resolveWithin(root: string, p: string): string` —— `path.resolve(root, p)` 后校验仍落在 `root` 内（`node:path` 规范化，Windows 下做大小写归一），越界抛「路径越界」
  - `export function runShell(command: string, opts: { cwd: string }): Promise<{ code: number; stdout: string; stderr: string }>` —— 按 `process.platform` 选 shell：`win32` 用 `pwsh -NoProfile -Command`（回退 `cmd /d /s /c`），其余用 `sh -c`；10s 超时
  - `export function makeFileTools(root: string): Record<'read' | 'write' | 'bash' | 'grep' | 'glob', KernelTool>` —— read/write/grep/glob 用 `resolveWithin` 校验路径在 `root` 内，bash 用 `runShell(command, { cwd: root })`；`read`/`grep`/`glob` 的 `requiresPermission=false`，`write`/`bash=true`。grep 用 `fast-glob` 找候选文件 + 逐文件正则匹配（M1 简版，M3 可换 ripgrep），glob 用 `fast-glob`（pattern 统一 `forwardSlashes`）。
  - `export function runTurn(input: { model: LanguageModel; system: string; messages: unknown[]; tools: Record<string, KernelTool>; abortSignal?: AbortSignal; baseSeq: number; onPermission(req: PermissionRequest): Promise<'allow' | 'deny'> }): AsyncIterable<LaneEvent>` —— 产出 `turn.started` / `text.*` / `reasoning.*` / `tool.*` / `step.*` / `turn.succeeded|failed|interrupted`

- [ ] **Step 1: 写失败测试** `packages/kernel/test/agent.test.ts`

```ts
import { describe, expect, it } from 'vitest';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MockLanguageModelV4 } from 'ai/test';
import { makeFileTools, runTurn } from '../src/agent';
import { EVENT, type LaneEvent, type PermissionRequest } from '@lane/lane-protocol';

async function collect(iter: AsyncIterable<LaneEvent>): Promise<LaneEvent[]> {
  const out: LaneEvent[] = [];
  for await (const e of iter) out.push(e);
  return out;
}

// 构造一个 mock 模型：steps[i] 是第 i 次模型调用返回的 v4 stream part 序列。
// 用 MockLanguageModelV4 + doStream 返回 ReadableStream；耗尽后复用最后一步。
function mockModel(steps: unknown[][]): unknown {
  let i = 0;
  return new MockLanguageModelV4({
    provider: 'test', modelId: 'm',
    doStream: async () => ({
      stream: new ReadableStream({
        start(c) {
          for (const p of steps[Math.min(i++, steps.length - 1)] ?? []) c.enqueue(p);
          c.close();
        },
      }),
    }),
  });
}

// v4 part 辅助：tool-call 的 input 必须是 JSON 字符串，finish 带 usage。
const toolCall = (toolName: string, input: unknown, id = 'c1') =>
  ({ type: 'tool-call', toolCallId: id, toolName, input: JSON.stringify(input) });
const textDelta = (delta: string, id = 't1') => ({ type: 'text-delta', id, delta });
const finish = () =>
  ({ type: 'finish', finishReason: 'stop', usage: { inputTokens: { total: 1 }, outputTokens: { total: 1 } } });

describe('makeFileTools', () => {
  it('read/write/grep/glob 拒绝越界路径与绝对路径', async () => {
    const root = await mkdtemp(join(tmpdir(), 'lane-'));
    const outside = join(tmpdir(), 'outside-' + Date.now());
    const tools = makeFileTools(root);
    await expect(tools.read.execute({ path: join('..', 'x') })).rejects.toThrow(/越界/);
    await expect(tools.write.execute({ path: outside, content: 'a' })).rejects.toThrow(/越界/);
    await expect(tools.grep.execute({ pattern: 'x', path: join('..', 'x') })).rejects.toThrow(/越界/);
    await expect(tools.glob.execute({ pattern: join('..', '*') })).rejects.toThrow(/越界/);
  });

  it('read 免审批，write/bash 需审批', () => {
    const tools = makeFileTools('/tmp/w');
    expect(tools.read.requiresPermission).toBe(false);
    expect(tools.grep.requiresPermission).toBe(false);
    expect(tools.glob.requiresPermission).toBe(false);
    expect(tools.write.requiresPermission).toBe(true);
    expect(tools.bash.requiresPermission).toBe(true);
  });

  it('bash 在 root 内执行，grep/glob 命中真实结果', async () => {
    const root = await mkdtemp(join(tmpdir(), 'lane-'));
    const tools = makeFileTools(root);
    await tools.write.execute({ path: 'a.txt', content: 'hello world' });
    // 用相对路径读文件，验证 bash 的 cwd 确实是 root（避免 /var 与 /private/var 的符号链接差异）
    const bash = await tools.bash.execute({ command: 'cat a.txt' });
    expect(bash.stdout.trim()).toBe('hello world');
    const grep = await tools.grep.execute({ pattern: 'hello', path: '.' });
    expect(grep.matches.length).toBeGreaterThan(0);
    const glob = await tools.glob.execute({ pattern: '*.txt' });
    expect(glob.files).toContain('a.txt');
  });
});

describe('runTurn', () => {
  it('把工具调用与文本映射为有序 Lane 事件，seq 单调递增', async () => {
    const root = await mkdtemp(join(tmpdir(), 'lane-'));
    const tools = makeFileTools(root);
    const model = mockModel([
      [toolCall('grep', { pattern: 'x', path: '.' }, 'c1')],
      [toolCall('write', { path: 'out.txt', content: 'x' }, 'c2')],
      [textDelta('ok'), finish()],
    ]);
    const asked: PermissionRequest[] = [];
    const events = await collect(
      runTurn({
        model, system: 's', messages: [{ role: 'user', content: 'do it' }],
        tools, baseSeq: 5, onPermission: async (req) => { asked.push(req); return 'allow'; },
      })
    );
    const types = events.map((e) => e.type);
    expect(types).toContain(EVENT.TurnStarted);
    expect(types).toContain(EVENT.ToolStarted);
    expect(types).toContain(EVENT.ToolCalled);
    expect(types).toContain(EVENT.ToolSucceeded);
    expect(types).toContain(EVENT.TextStarted);
    expect(types).toContain(EVENT.TextDelta);
    expect(types).toContain(EVENT.TextEnded);
    expect(types.at(-1)).toBe(EVENT.TurnSucceeded);
    // seq 单调：从 baseSeq=5 起，每个事件 +1
    expect(events.map((e) => e.seq)).toEqual(events.map((_, i) => 5 + i));
    // grep 免审批，write 审批一次
    expect(asked.map((r) => r.toolName)).toEqual(['write']);
  });

  it('onPermission 拒绝时 write 不执行，产出 tool.failed', async () => {
    const root = await mkdtemp(join(tmpdir(), 'lane-'));
    const tools = makeFileTools(root);
    const model = mockModel([[toolCall('write', { path: 'out.txt', content: 'x' }, 'c1')], [finish()]]);
    const events = await collect(
      runTurn({
        model, system: 's', messages: [{ role: 'user', content: 'do' }],
        tools, baseSeq: 0, onPermission: async () => 'deny',
      })
    );
    const failed = events.find((e) => e.type === EVENT.ToolFailed);
    expect(failed).toBeDefined();
    expect(String((failed!.data as any).error)).toContain('拒绝');
    await expect(readFile(join(root, 'out.txt'))).rejects.toThrow();
  });

  it('abort 时产出 turn.interrupted', async () => {
    const tools = makeFileTools('/tmp/w');
    const ac = new AbortController();
    const model = mockModel([[textDelta('partial')]]);
    const iter = runTurn({
      model, system: 's', messages: [{ role: 'user', content: 'x' }],
      tools, baseSeq: 0, onPermission: async () => 'allow', abortSignal: ac.signal,
    });
    ac.abort();
    const events = await collect(iter);
    expect(events.at(-1)?.type).toBe(EVENT.TurnInterrupted);
  });
});
```

> 注：`mockModel` 的 doStream 返回 v4 part（`tool-call` 的 `input` 为 JSON 字符串、`finish` 带 `usage`），是 `streamText` 消费的 provider 层流；实现者按 AI SDK 7 的 `MockLanguageModelV4` 与 `LanguageModelV4StreamPart` 精确签名落代码。

- [ ] **Step 2: 跑测试确认失败**

Run: `bun run test -- packages/kernel/test/agent.test.ts`
Expected: FAIL

- [ ] **Step 3: 实现 `runTurn` 于 `agent.ts`，工具于 `tools.ts`**

`tools.ts` 实现 `resolveWithin`（`node:path` 规范化 + 大小写归一）与 `runShell`（按 `process.platform` 选 shell）；`makeFileTools` 复用二者。`runTurn` 用 `streamText({ model, system, messages, tools, stopWhen: stepCountIs(8), abortSignal })`。工具 `execute` 内：若 `requiresPermission` 则先 `await onPermission({ id, toolName, input })`，`deny` 则抛 `DeniedError`；`for await (part of result.fullStream)` 把 AI SDK 的 `start-step`/`text-delta`/`tool-call`/`tool-result`/`tool-error`/`finish-step` 映射为 Lane 事件；`tool-call` 的 `input` 先 `JSON.parse`，失败记 `tool.failed`（`retryable=false`）；`DeniedError` 映射为 `tool.failed`。abort 时 yield `turn.interrupted`。`seq` 由 `baseSeq` 递增。

- [ ] **Step 4: 跑测试确认通过**

Run: `bun run test -- packages/kernel/test/agent.test.ts`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add packages/kernel/src/agent.ts packages/kernel/src/tools.ts packages/kernel/test/agent.test.ts packages/kernel/package.json
git commit -m "feat(kernel): AI SDK agent 循环、文件工具与权限审批"
```

---

### Task 3: 内核 HTTP/SSE server + 鉴权 + 权限桥

**Files:**
- Create: `packages/kernel/src/auth.ts`
- Create: `packages/kernel/src/models.ts`
- Create: `packages/kernel/src/server.ts`
- Create: `packages/kernel/package.json`（补 `express`、`@types/express` 依赖）
- Test: `packages/kernel/test/server.test.ts`

**Interfaces:**
- Consumes: `runTurn`、`makeFileTools`（Task 2）、`encodeEvent`、`LaneErrorBody`（Task 1）
- Produces（Task 4 依赖）:
  - `export function issueToken(ttlMs: number): { token: string; expiresAt: number }`
  - `export function createLaneServer(opts: { root: string; token: string; model: LanguageModel }): Express`（返回挂好路由与中间件的 express app，**不 listen**，由调用方 `app.listen(port)`)
  - 路由（无持久化，会话存内存）：`GET /v1/health`、`GET /v1/sessions`、`POST /v1/sessions`、`GET /v1/sessions/:id`、`POST /v1/sessions/:id/prompt`、`POST /v1/sessions/:id/interrupt`、`POST /v1/sessions/:id`（rename）、`GET /v1/sessions/:id/messages`、`POST /v1/permissions/:id`（`{ decision: 'allow' | 'deny' }`）、`GET /v1/models`、`GET /v1/events`（SSE）

- [ ] **Step 1: 写失败测试** `packages/kernel/test/server.test.ts`

```ts
import { describe, expect, it } from 'vitest';
import type { AddressInfo } from 'node:net';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MockLanguageModelV4 } from 'ai/test';
import { createLaneServer, issueToken } from '../src/server';
import { EVENT, type LaneEvent } from '@lane/lane-protocol';

async function start(model: unknown) {
  const root = await mkdtemp(join(tmpdir(), 'lane-'));
  const { token } = issueToken(60_000);
  const app = createLaneServer({ root, token, model });
  const server = app.listen(0);
  await new Promise((r) => server.once('listening', r));
  const port = (server.address() as AddressInfo).port;
  return { server, root, token, baseUrl: `http://127.0.0.1:${port}` };
}

const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

// 读 SSE 到一个事件数组，读满 n 个或超时即返回
async function readEvents(baseUrl: string, token: string, n: number, timeoutMs = 5000): Promise<LaneEvent[]> {
  const res = await fetch(`${baseUrl}/v1/events`, { headers: auth(token) });
  const reader = res.body!.getReader();
  const dec = new TextDecoder();
  let buf = '';
  const out: LaneEvent[] = [];
  const timer = setTimeout(() => reader.cancel(), timeoutMs);
  while (out.length < n) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let i = buf.indexOf('\n\n');
    while (i !== -1) {
      const line = buf.slice(0, i).split('\n').find((x) => x.startsWith('data: '));
      if (line) out.push(JSON.parse(line.slice(6)));
      buf = buf.slice(i + 2);
      i = buf.indexOf('\n\n');
    }
  }
  clearTimeout(timer);
  return out;
}

// 产一个 write tool-call 的 mock 模型（复用 Task 2 的构造思路）
function mockWriteModel() {
  return new MockLanguageModelV4({
    provider: 'test', modelId: 'm',
    doStream: async () => ({
      stream: new ReadableStream({
        start(c) {
          c.enqueue({ type: 'tool-call', toolCallId: 'c1', toolName: 'write', input: JSON.stringify({ path: 'x.txt', content: 'x' }) });
          c.close();
        },
      }),
    }),
  });
}

describe('鉴权', () => {
  it('无 token 与错 token 都返回 401，body 是 auth 分类', async () => {
    const { baseUrl } = await start(mockWriteModel());
    const noAuth = await fetch(`${baseUrl}/v1/sessions`);
    expect(noAuth.status).toBe(401);
    expect(await noAuth.json()).toMatchObject({ code: 'auth', retryable: false });
    const bad = await fetch(`${baseUrl}/v1/sessions`, { headers: auth('wrong') });
    expect(bad.status).toBe(401);
  });
});

describe('会话', () => {
  it('创建会话返回 id，prompt 后 messages 含 user 消息', async () => {
    const { baseUrl, token } = await start(mockWriteModel());
    const created = await fetch(`${baseUrl}/v1/sessions`, { method: 'POST', headers: auth(token), body: '{}' });
    const session = await created.json();
    expect(typeof session.id).toBe('string');
    await fetch(`${baseUrl}/v1/sessions/${session.id}/prompt`, { method: 'POST', headers: auth(token), body: JSON.stringify({ text: 'hi' }) });
    const messages = await (await fetch(`${baseUrl}/v1/sessions/${session.id}/messages`, { headers: auth(token) })).json();
    expect(messages.data.some((m: any) => m.type === 'user' && m.text === 'hi')).toBe(true);
  });
});

describe('权限桥', () => {
  it('deny 后工具失败且文件未写', async () => {
    const { baseUrl, token, root } = await start(mockWriteModel());
    const created = await fetch(`${baseUrl}/v1/sessions`, { method: 'POST', headers: auth(token), body: '{}' });
    const session = await created.json();
    const events = readEvents(baseUrl, token, 4);
    await fetch(`${baseUrl}/v1/sessions/${session.id}/prompt`, { method: 'POST', headers: auth(token), body: JSON.stringify({ text: 'write' }) });
    const got = await events;
    const asked = got.find((e) => e.type === EVENT.PermissionAsked);
    expect(asked).toBeDefined();
    await fetch(`${baseUrl}/v1/permissions/${(asked!.data as any).id}`, { method: 'POST', headers: auth(token), body: JSON.stringify({ decision: 'deny' }) });
    const failed = (await readEvents(baseUrl, token, 6)).find((e) => e.type === EVENT.ToolFailed);
    expect(failed).toBeDefined();
    await expect(readFile(join(root, 'x.txt'))).rejects.toThrow();
  });
});

describe('错误分类', () => {
  it('模型抛异常 → 事件标 internal 且不回传堆栈', async () => {
    const boom = {
      doStream: async () => { throw new Error('secret stack trace'); },
    };
    const { baseUrl, token } = await start(boom);
    const created = await fetch(`${baseUrl}/v1/sessions`, { method: 'POST', headers: auth(token), body: '{}' });
    const session = await created.json();
    await fetch(`${baseUrl}/v1/sessions/${session.id}/prompt`, { method: 'POST', headers: auth(token), body: JSON.stringify({ text: 'x' }) });
    const messages = await (await fetch(`${baseUrl}/v1/sessions/${session.id}/messages`, { headers: auth(token) })).json();
    const failed = messages.data.find((m: any) => m.type === 'assistant');
    const err = failed?.error;
    expect(err.code).toBe('internal');
    expect(JSON.stringify(err)).not.toContain('secret stack trace');
  });
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `bun run test -- packages/kernel/test/server.test.ts`
Expected: FAIL

- [ ] **Step 3: 实现 `createLaneServer`、`issueToken`、静态模型表于 `server.ts`/`auth.ts`/`models.ts`**

用 express 组织：`app.use('/v1', 鉴权中间件)` 统一校验 `Authorization: Bearer <token>` 与过期，失败一律 401；各路由用 `app.get`/`app.post` 注册。`/v1/events` 写 SSE（`Content-Type: text/event-stream`，`res.write` 逐事件 `encodeEvent` 后广播），带 `Last-Event-ID` 的请求从内存回放。`onPermission` 实现：把 `PermissionRequest` 登记到内存 map、广播 `permission.asked`，返回一个待 `POST /v1/permissions/:id` resolve 的 Promise。工具用 `makeFileTools(opts.root)`。`issueToken` 返回随机 token + `expiresAt`；`models.ts` 导出一份静态模型表（OpenAI / DeepSeek / Qwen / GLM / Kimi / 本地 OpenAI 兼容）供 `GET /v1/models` 返回。

- [ ] **Step 4: 跑测试确认通过**

Run: `bun run test -- packages/kernel/test/server.test.ts`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add packages/kernel/src/server.ts packages/kernel/src/auth.ts packages/kernel/src/models.ts packages/kernel/test/server.test.ts
git commit -m "feat(kernel): HTTP/SSE server、Bearer 鉴权与权限桥"
```

---

### Task 4: 渲染端 `LaneClient` 类型与 HTTP 实现

**Files:**
- Create: `apps/web/src/core/lib/laneClient.ts`
- Test: `apps/web/test/lane-client.test.ts`
- Modify: `apps/web/vite.config.ts`、`apps/web/tsconfig.json`、根 `vitest.config.ts`（加 `@lane/lane-protocol` 别名）

**Interfaces:**
- Consumes: `LaneEvent`、`SessionInfo`、`LaneMessage`、`LaneErrorBody`、`PermissionRequest`（Task 1）、server 路由（Task 3）
- Produces（Task 5 依赖）:
  - `export type LaneClient = { event: { subscribe(signal?: AbortSignal): AsyncIterable<LaneEvent> }; session: { list(); create(); get(id); prompt(id, text); interrupt(id); update(id, patch); messages(id) }; model: { list() }; permission: { reply(id, decision: 'allow' | 'deny') } }`
  - `export function createLaneClient(opts: { baseUrl: string; token: string }): LaneClient`
  - `export class LaneClientError extends Error { code: LaneErrorBody['code']; retryable: boolean }`

- [ ] **Step 1: 写失败测试** `apps/web/test/lane-client.test.ts`

```ts
import { describe, expect, it } from 'vitest';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createLaneClient, LaneClientError } from '@core/lib/laneClient';
import { encodeEvent, type LaneEvent } from '@lane/lane-protocol';

type Handler = (req: IncomingMessage, res: ServerResponse, body: string) => void | Promise<void>;

async function startMock(handler: Handler) {
  const calls: Array<{ method: string; url: string; body: string; auth: string }> = [];
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const c of req) body += c;
    calls.push({ method: req.method!, url: req.url!, body, auth: String(req.headers.authorization ?? '') });
    await handler(req, res, body);
  });
  await new Promise((r) => server.listen(0, r));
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
      method: 'POST', url: '/v1/sessions/s1/prompt', body: '{"text":"hi"}', auth: 'Bearer tok',
    });
    expect(calls[1]).toMatchObject({
      method: 'POST', url: '/v1/permissions/p1', body: '{"decision":"deny"}',
    });
  });
});

describe('SSE 订阅', () => {
  it('按序 yield 事件并按 seq 去重', async () => {
    const e1 = encodeEvent({ id: 'a', seq: 1, created: 1, type: 'text.delta', data: { delta: 'a' } });
    const e2 = encodeEvent({ id: 'b', seq: 2, created: 2, type: 'text.delta', data: { delta: 'b' } });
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
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `bun run test -- apps/web/test/lane-client.test.ts`
Expected: FAIL

- [ ] **Step 3: 实现 `createLaneClient` 于 `laneClient.ts`**

`event.subscribe` 用 `fetch` + `ReadableStream` 手解 SSE（复用 `@lane/lane-protocol` 的 decoder 做异步累积），按 `seq` 去重并维护 `Last-Event-ID`。其余方法走 `fetch` + `Authorization: Bearer`，非 2xx 解析 body 抛 `LaneClientError`。

- [ ] **Step 4: 跑测试确认通过**

Run: `bun run test -- apps/web/test/lane-client.test.ts`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add apps/web/src/core/lib/laneClient.ts apps/web/test/lane-client.test.ts apps/web/vite.config.ts apps/web/tsconfig.json vitest.config.ts
git commit -m "feat(web): 新增 LaneClient 与协议别名"
```

---

### Task 5: 端到端验证（node 自动化，不依赖浏览器）

**Files:**
- Create: `apps/web/test/e2e.test.ts`（放在 web 侧，`@core`/`@lane/*` 别名现成）
- Create: `packages/kernel/src/main.ts`（`node packages/kernel/src/main.ts` 手动启动脚本）
- Modify: `apps/web/vite.config.ts`、`apps/web/tsconfig.json`、根 `vitest.config.ts`（加 `@lane/kernel` 别名，dev/test 用途）

**Interfaces:**
- Consumes: `createLaneServer`（Task 3）、`createLaneClient`（Task 4）

- [ ] **Step 1: 写失败端到端测试** `apps/web/test/e2e.test.ts`

```ts
import { describe, expect, it } from 'vitest';
import type { AddressInfo } from 'node:net';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MockLanguageModelV4 } from 'ai/test';
import { createLaneServer, issueToken } from '@lane/kernel';
import { createLaneClient } from '@core/lib/laneClient';
import { EVENT, type LaneEvent } from '@lane/lane-protocol';

function mockModel() {
  let i = 0;
  const steps = [
    [{ type: 'tool-call', toolCallId: 'c1', toolName: 'write', input: JSON.stringify({ path: 'out.txt', content: 'done' }) }],
    [
      { type: 'text-delta', id: 't1', delta: '完成' },
      { type: 'finish', finishReason: 'stop', usage: { inputTokens: { total: 1 }, outputTokens: { total: 1 } } },
    ],
  ];
  return new MockLanguageModelV4({
    provider: 'test', modelId: 'm',
    doStream: async () => ({
      stream: new ReadableStream({
        start(c) {
          for (const p of steps[Math.min(i++, steps.length - 1)] ?? []) c.enqueue(p);
          c.close();
        },
      }),
    }),
  });
}

describe('端到端闭环', () => {
  it('create → prompt → 权限审批 → 工具执行 → 文本 → 完成，消息可重建', async () => {
    const root = await mkdtemp(join(tmpdir(), 'lane-'));
    const { token } = issueToken(60_000);
    const app = createLaneServer({ root, token, model: mockModel() });
    const server = app.listen(0);
    await new Promise((r) => server.once('listening', r));
    const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const client = createLaneClient({ baseUrl, token });

    const events: LaneEvent[] = [];
    // 订阅并自动批准权限请求
    const sub = (async () => {
      for await (const e of client.event.subscribe()) {
        events.push(e);
        if (e.type === EVENT.PermissionAsked) {
          await client.permission.reply((e.data as { id: string }).id, 'allow');
        }
      }
    })();

    const session = await client.session.create({});
    await client.session.prompt(session.id, '写文件');

    // 等一轮结束
    const deadline = Date.now() + 8000;
    while (!events.some((e) => e.type === EVENT.TurnSucceeded) && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 50));
    }

    const types = events.map((e) => e.type);
    for (const t of [EVENT.TurnStarted, EVENT.PermissionAsked, EVENT.ToolSucceeded, EVENT.TurnSucceeded]) {
      expect(types).toContain(t);
    }

    const messages = await client.session.messages(session.id);
    expect(messages.data.some((m: any) => m.type === 'user')).toBe(true);
    expect(messages.data.some((m: any) => m.type === 'assistant')).toBe(true);
    expect(await readFile(join(root, 'out.txt'), 'utf8')).toBe('done');

    server.close();
    await sub;
  });
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `bun run test -- apps/web/test/e2e.test.ts`
Expected: FAIL（模块不存在）

- [ ] **Step 3: 写 `main.ts` 启动脚本**

读 `~/.config/opencode/opencode.json`（或 env `LANE_CONFIG`）里第一个 OpenAI 兼容供应商，`issueToken` + `createLaneServer`，打印 `http://127.0.0.1:<port>` 与 token；用 `@ai-sdk/openai-compatible` 实例化真实模型。

- [ ] **Step 4: 跑端到端测试确认通过**

Run: `bun run test -- apps/web/test/e2e.test.ts`
Expected: PASS

- [ ] **Step 5: 类型与构建检查**

Run: `npx tsc -p apps/web/tsconfig.json`、`bun run build`
Expected: 均通过（`tsc` 需 `@lane/lane-protocol` 与 `@lane/kernel` 别名已加，否则回 Task 4 修）

- [ ] **Step 6: Commit**

```bash
git add apps/web/test/e2e.test.ts packages/kernel/src/main.ts apps/web/vite.config.ts apps/web/tsconfig.json vitest.config.ts
git commit -m "feat(kernel): 端到端验证与手动启动脚本"
```

---

## 清理与收尾（Task 5 之后）

- [ ] 删除 spike 一次性文件：`apps/web/src/web/spike.html`、`apps/web/src/web/spike/`、`/tmp/lane-ai-spike`（临时依赖与脚本）
- [ ] `git rm` spike 文件，`git commit -m "chore(kernel): 移除 spike 一次性验证"`

## Windows 验收点（M1 收尾时人工确认，M3 打包前必须过）

- `runShell` 在 Windows 用 `pwsh -NoProfile -Command`（回退 `cmd`）跑通 `write` + `cat` 相对路径用例；macOS/Linux 走 `sh -c`
- `resolveWithin` 对 `C:\Foo` / `c:\foo` 视为同一路径，对 `..\..` 跨根、盘符外路径一律拒绝
- `fast-glob` 的 pattern 统一 `forwardSlashes`，Windows 反斜杠输入能正确匹配
- 测试路径全部用 `path.join`/`path.resolve` 构造，无写死 `/` 分隔符；`bun run test` 在 Windows 全绿

## M2–M4（后续 plan，本计划不展开）

- M2：SQLite 新 schema + 会话/消息持久化 + 旧 `opencode.db` 一次性导入 + 分页
- M3：模型/角色选择、技能加载、轨迹 step 汇总、压缩、手机同步、Electron utilityProcess 内嵌
- M4：删除 `@opencode/*` 依赖与 embedded host，`opencode.json` 改自研元数据读取
