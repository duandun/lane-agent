# Lane 页面能力收口到内核 HTTP API 实现计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 把文件、配置、技能、应用信息从 Electron IPC 收口到内核 `/v1` HTTP API，并抽出共享契约与 fetch 客户端，供 Web、未来 mobile/CLI 复用。

**Architecture:** `@lane/lane-protocol` 增加 API DTO（zod），新 `@lane/lane-client` 提供无 React/Electron 依赖的 REST 客户端；内核新增配置/文件/技能/info 路由并复用这些 DTO 校验；Web 改为调用 client，Electron 仅保留目录选择、打开文件夹、局域网端点、启动 URL/token。

**Tech Stack:** Bun workspaces、TypeScript、zod v4、Express 5、vitest、AI SDK（仅现有聊天链路）。

**Spec:** `docs/superpowers/specs/2026-12-03-service-api-architecture-design.md`

## Global Constraints

- 新包保持源码直出：`main` / `types` 指向 `src/index.ts`，不加构建步骤。
- 所有新接口在 `/v1` 下，沿用 Bearer token 和 `{ code, message, retryable }` 错误体。
- 所有文件路径必须经过 `resolveWithin`（词法 + realpath）；技能保存还要保留 `.skill-lock.json`、`.installed`、软链接保护。
- 配置层路径：全局 = `dirname(opts.configPath)/lane.json`；项目 = `<location>/.lane/lane.json`。
- 配置读返回明文，包括 provider API key。
- 不做旧 IPC 兼容；桌面端与 Web 同版本发布。
- 注释和 UI 文案用中文；新增/修改文件用 Prettier 格式化。

## Review Focus

- 文件列目录/二进制写入的越界输入（`..`、绝对路径、软链接）必须返回 400，不能读到工作区外。
- 配置写入遇到损坏 JSON 时必须拒绝写入并保留原文件，不能把配置清空。
- 身份指令重复执行不能重复追加 instructions，也不能覆盖用户已编辑的文件。
- 技能保存对受管技能、`.installed`、软链接、同名覆盖的处理必须与旧 IPC 完全一致。
- 模型编辑器读取全局层，不能展示/修改项目层模型（避免出现改不动的条目）。

---

### Task 1: 共享 API DTO

**Files:**

- Create: `packages/lane-protocol/src/api/config.ts`
- Create: `packages/lane-protocol/src/api/files.ts`
- Create: `packages/lane-protocol/src/api/skills.ts`
- Create: `packages/lane-protocol/src/api/info.ts`
- Modify: `packages/lane-protocol/src/index.ts`
- Test: `packages/lane-protocol/test/api.test.ts`

**Interfaces:**

- Produces: `ConfigResponseSchema`、`ModelWriteSchema`、`ModelPatchSchema`、`AgentWriteSchema`、`AgentTemplateSchema`、`AgentTemplatesResponseSchema`、`SeedAgentsResponseSchema`、`IdentityResponseSchema`、`FileEntrySchema`、`FileListResponseSchema`、`FileBytesSchema`、`SaveSkillRequestSchema`、`SaveSkillResultSchema`、`SkillListResponseSchema`、`InfoResponseSchema` 及对应 `z.infer` 类型。

- [ ] **Step 1: 写失败测试**

`packages/lane-protocol/test/api.test.ts`：

```ts
import { describe, expect, it } from 'vitest';
import {
  ConfigResponseSchema,
  ModelWriteSchema,
  SaveSkillResultSchema,
  FileListResponseSchema,
  InfoResponseSchema,
} from '../src/index';

describe('API DTO', () => {
  it('配置响应接受任意 JSON 对象', () => {
    expect(ConfigResponseSchema.parse({ config: { providers: {} } }).config).toEqual({
      providers: {},
    });
  });

  it('模型写入允许部分 provider/model 字段', () => {
    const parsed = ModelWriteSchema.parse({
      previousModelID: 'old',
      provider: { settings: { baseURL: 'https://x', apiKey: 'k' } },
      model: { capabilities: { input: ['text'] }, reasoningEffort: null },
    });
    expect(parsed.previousModelID).toBe('old');
  });

  it('技能保存结果区分成功与失败原因', () => {
    expect(SaveSkillResultSchema.parse({ ok: true, path: '/x' }).ok).toBe(true);
    expect(SaveSkillResultSchema.parse({ ok: false, reason: 'managed', message: 'x' }).ok).toBe(
      false
    );
  });

  it('文件列表与 info 形状固定', () => {
    expect(
      FileListResponseSchema.parse({ entries: [{ name: 'a', path: 'a', dir: false }] }).entries
    ).toHaveLength(1);
    expect(InfoResponseSchema.parse({ cwd: '/w', platform: 'darwin', arch: 'arm64' }).cwd).toBe(
      '/w'
    );
  });
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `bun run test -- packages/lane-protocol/test/api.test.ts`
Expected: FAIL，`../src/index` 没有这些导出。

- [ ] **Step 3: 实现 DTO 并导出**

`config.ts` 定义 `JsonObjectSchema = z.record(z.string(), z.unknown())`、
`ConfigResponseSchema = z.object({ config: JsonObjectSchema })`；
`ModelWriteSchema` 字段：`previousModelID?`、`provider?{name?,package?,env?,settings?{baseURL?,apiKey?}}`、`model?{name?,settings?:record,capabilities?{input:('text'|'image')[]},limit?,cost?,reasoningEffort?:'low'|'medium'|'high'|null}`；
`ModelPatchSchema = ModelWriteSchema.omit({ previousModelID: true })`；
`AgentWriteSchema` 字段：`previousID?`、`description?|null`、`system?|null`、`model?|null`；
`AgentTemplateSchema = AgentInfoSchema.extend({ system: z.string(), description: z.string() })`；
`AgentTemplatesResponseSchema = z.object({ data: z.array(AgentTemplateSchema) })`；
`SeedAgentsResponseSchema = z.object({ seeded: z.number().int().nonnegative() })`；
`IdentityResponseSchema = z.object({ path: z.string() })`。

`files.ts`：`FileEntrySchema{name,path,dir}`、`FileListResponseSchema{entries}`、
`FileBytesSchema{data:string}`（base64）。

`skills.ts`：`SaveSkillRequestSchema{name,description,body,overwrite?}`；
`SaveSkillResultSchema` 为 `z.discriminatedUnion('ok', [成功 {ok:true,path}, 失败 {ok:false,reason:'invalid'|'managed'|'exists'|'symlink',message?}])`；
`SkillListResponseSchema = z.object({ data: z.array(SkillInfoSchema), root: z.string(), agentDesktopBin: z.string().nullable() })`。

`info.ts`：`InfoResponseSchema{ cwd, platform, arch }`。

`index.ts` 导出全部 schema 和 `z.infer` 类型。

- [ ] **Step 4: 运行测试确认通过**

Run: `bun run test -- packages/lane-protocol/test/api.test.ts`
Expected: PASS。

- [ ] **Step 5: Commit**

```bash
git add packages/lane-protocol/src/api packages/lane-protocol/src/index.ts packages/lane-protocol/test/api.test.ts
git commit -m "feat(protocol): 增加内核 HTTP API DTO"
```

---

### Task 2: 新 `lane-client` 包并迁移现有 REST 客户端

**Files:**

- Create: `packages/lane-client/package.json`
- Create: `packages/lane-client/src/http.ts`
- Create: `packages/lane-client/src/client.ts`
- Move: `apps/web/src/core/lib/laneClient.ts` → `packages/lane-client/src/client.ts`（保留全部现有方法）
- Move: `apps/web/test/lane-client.test.ts` → `packages/lane-client/test/client.test.ts`
- Modify: `vitest.config.ts`（增加 `@lane/lane-client` 别名）
- Modify: `apps/web/src/core/lib/client.ts`（`makeClient` 改为从包导入）
- Delete: `apps/web/src/core/lib/laneClient.ts`

**Interfaces:**

- Produces: `createLaneClient(opts: { baseUrl: string; token: string }): LaneClient`、`LaneClient` 类型、`LaneClientError`。
- 行为与现有 `createLaneClient` 完全一致；任务 3 再新增方法。

- [ ] **Step 1: 写/迁移测试**

把现有 `apps/web/test/lane-client.test.ts` 移到 `packages/lane-client/test/client.test.ts`，只把 import 改成：

```ts
import { createLaneClient, LaneClientError } from '../src/client';
```

测试内容不变。

- [ ] **Step 2: 运行测试确认失败**

Run: `bun run test -- packages/lane-client/test/client.test.ts`
Expected: FAIL，模块不存在。

- [ ] **Step 3: 建包并迁移实现**

`package.json`：

```json
{
  "name": "@lane/lane-client",
  "version": "0.0.0",
  "private": true,
  "type": "module",
  "main": "./src/index.ts",
  "types": "./src/index.ts",
  "exports": { ".": { "types": "./src/index.ts", "import": "./src/index.ts" } },
  "dependencies": { "@lane/lane-protocol": "workspace:*" }
}
```

把 `apps/web/src/core/lib/laneClient.ts` 的实现拆到 `http.ts`（`errorFrom`、`withQuery`、request 封装）和 `client.ts`（`LaneClient` 类型 + `createLaneClient`）。`src/index.ts` 重导出两者。

`vitest.config.ts` 加 `'@lane/lane-client': alias('packages/lane-client/src/index.ts')`。
`apps/web/src/core/lib/client.ts` 改为：

```ts
import { createLaneClient, type LaneClient } from '@lane/lane-client';
export type { LaneClient };
export function makeClient(conn: Conn): LaneClient {
  return createLaneClient({ baseUrl: conn.baseUrl, token: conn.token });
}
```

删除 `apps/web/src/core/lib/laneClient.ts`；全仓搜索 `@core/lib/laneClient`，改为 `@core/lib/client` 或 `@lane/lane-client`。

- [ ] **Step 4: 安装、测试、类型检查**

Run: `bun install && bun run test -- packages/lane-client/test/client.test.ts && npx tsc -p apps/web/tsconfig.json --noEmit`
Expected: 测试 PASS，类型无报错。

- [ ] **Step 5: Commit**

```bash
git add packages/lane-client vitest.config.ts apps/web/src/core/lib/client.ts
git rm apps/web/src/core/lib/laneClient.ts apps/web/test/lane-client.test.ts
git commit -m "refactor(client): 抽出共享 lane-client 包"
```

---

### Task 3: `lane-client` 新增配置/文件/技能/info 方法

**Files:**

- Modify: `packages/lane-client/src/client.ts`
- Modify: `packages/lane-client/src/http.ts`（如需 base64 编码辅助）
- Test: `packages/lane-client/test/client.test.ts`

**Interfaces:**

- Consumes: Task 1 的 DTO。
- Produces（加入 `LaneClient`）：

```ts
config: {
  read(input?: { location?: string; layer?: 'global' | 'project' }): Promise<ConfigResponse>;
  putModel(input: { providerID: string; modelID: string } & ModelWrite): Promise<void>;
  patchModel(input: { providerID: string; modelID: string } & ModelPatch): Promise<void>;
  deleteModel(input: { providerID: string; modelID: string }): Promise<void>;
  agentTemplates(): Promise<AgentTemplatesResponse>;
  putAgent(input: { location?: string; id: string } & AgentWrite): Promise<void>;
  deleteAgent(input: { location?: string; id: string }): Promise<void>;
  seedAgents(input?: { location?: string }): Promise<SeedAgentsResponse>;
  ensureIdentity(): Promise<IdentityResponse>;
};
file: {
  read / write（现有）
  list(input: { location?: string; dir?: string }): Promise<FileListResponse>;
  writeBytes(input: { location?: string; path: string; data: Uint8Array }): Promise<void>;
};
skill: {
  list(input?: { location?: string }): Promise<SkillListResponse>;
  save(input: SaveSkillRequest): Promise<SaveSkillResult>;
};
info(): Promise<InfoResponse>;
```

- [ ] **Step 1: 写失败测试（请求形状）**

在 `client.test.ts` 新增：

```ts
it('config/files/skills/info 的 URL 与请求体', async () => {
  const { baseUrl, calls } = await startMock((req, res) => json(res, 200, {}));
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
```

- [ ] **Step 2: 运行测试确认失败**

Run: `bun run test -- packages/lane-client/test/client.test.ts`
Expected: FAIL，方法不存在。

- [ ] **Step 3: 实现方法**

按上面的 URL/方法实现；`writeBytes` 用 `Buffer.from(data).toString('base64')` 或手写 base64（包内不引 Node 类型时可实现小工具），请求体 `{ data }`。`config.putAgent` 的 query 带 `location`，body 直接是 `AgentWrite`；`deleteAgent` 为 `DELETE /v1/config/agents/{id}?location=`；`seedAgents` 为 `POST /v1/config/agents/seed?location=`；`ensureIdentity` 为 `POST /v1/config/identity`；`agentTemplates` 为 `GET /v1/agents/templates`。

- [ ] **Step 4: 运行测试确认通过**

Run: `bun run test -- packages/lane-client/test/client.test.ts`
Expected: PASS。

- [ ] **Step 5: Commit**

```bash
git add packages/lane-client
git commit -m "feat(client): 支持配置、文件、技能与 info 接口"
```

---

### Task 4: 内核配置层读取与模型写接口

**Files:**

- Create: `packages/kernel/src/configApi.ts`
- Modify: `packages/kernel/src/config.ts`（如需导出分层合并工具）
- Modify: `packages/kernel/src/server.ts`
- Test: `packages/kernel/test/config-api.test.ts`

**Interfaces:**

- Produces:

```ts
export function readConfigLayers(
  configPath: string,
  location: string
): {
  global: Record<string, unknown>;
  project: Record<string, unknown>;
  merged: Record<string, unknown>;
};
export function writeModel(
  configPath: string,
  providerID: string,
  modelID: string,
  input: ModelWrite
): void;
export function patchModel(
  configPath: string,
  providerID: string,
  modelID: string,
  input: ModelPatch
): void;
export function deleteModel(configPath: string, providerID: string, modelID: string): void;
```

- 路由：`GET /v1/config`、`PUT/PATCH/DELETE /v1/config/models/:providerID/:modelID`。
- 读层遇到损坏 JSON 抛错；写接口先读后写，解析失败不落盘。

- [ ] **Step 1: 写失败测试**

`config-api.test.ts`：

```ts
it('合并全局与项目层，保留未知字段', async () => {
  // 写 global {model:'a', custom:1, providers:{p:{models:{m:{name:'g'}}}}}
  // 写 project {model:'b', providers:{p:{models:{n:{name:'p'}}}}}
  // readConfigLayers().merged 同时包含 custom、m、n，model 为 'b'
});

it('PUT 模型深合并并保留其他条目；null 删除 reasoningEffort', () => { ... });

it('previousModelID 改名；省略 apiKey 保留旧值', () => { ... });

it('DELETE 最后一个模型时移除 provider', () => { ... });

it('损坏的全局 JSON 不写入', () => { ... });
```

- [ ] **Step 2: 运行测试确认失败**

Run: `bun run test -- packages/kernel/test/config-api.test.ts`
Expected: FAIL，模块/函数不存在。

- [ ] **Step 3: 实现 helper 与路由**

- `readConfigLayers`：`globalPath = configPath`，`projectPath = join(location, '.lane', 'lane.json')`；不存在返回 `{}`；JSON 解析失败抛 `new Error('配置解析失败：<path>')`。合并规则：浅合并标量，`providers`/`agents` 两层深合并（复用或导出 `config.ts` 的合并逻辑）。
- `writeModel`：读全局层 → 校验 `package` 为空或 `openai-compatible` → 若 `previousModelID` 存在且不同，删除旧模型 → 深合并 provider/model（`null` 删除字段）→ 原子写（临时文件 + rename）。
- `patchModel`：要求条目存在，否则抛错；同样深合并。
- `deleteModel`：删除模型；provider 没有模型时删除 provider。
- 路由用 Task 1 的 DTO 做 `safeParse`，失败统一 `fail(res, 400, 'invalid-request', ...)`；helper 抛错映射 500。
- `GET /v1/config`：`layer` 为 `global|project` 时返回对应层，否则返回 merged；响应 `{ config }`。

- [ ] **Step 4: 运行测试确认通过**

Run: `bun run test -- packages/kernel/test/config-api.test.ts`
Expected: PASS。

- [ ] **Step 5: Commit**

```bash
git add packages/kernel/src/configApi.ts packages/kernel/src/config.ts packages/kernel/src/server.ts packages/kernel/test/config-api.test.ts
git commit -m "feat(kernel): 配置分层读取与模型写接口"
```

---

### Task 5: 内核角色模板、角色写入与身份指令

**Files:**

- Create: `packages/kernel/src/defaults.ts`
- Modify: `packages/kernel/src/configApi.ts`
- Modify: `packages/kernel/src/server.ts`
- Test: `packages/kernel/test/config-api.test.ts`

**Interfaces:**

- Produces:

```ts
export const DEFAULT_AGENTS: Array<{
  id: string;
  name: string;
  description: string;
  system: string;
}>;
export const LANE_IDENTITY: string;
export function writeAgent(location: string, id: string, input: AgentWrite): void;
export function deleteAgent(location: string, id: string): void;
export function seedAgents(location: string): number;
export function ensureIdentity(configPath: string): string;
```

- 路由：`GET /v1/agents/templates`、`PUT/DELETE /v1/config/agents/:id`、`POST /v1/config/agents/seed`、`POST /v1/config/identity`。

- [ ] **Step 1: 写失败测试**

```ts
it('seed 只写入缺失角色，不覆盖已有 id，返回写入数量', () => { ... });
it('PUT 角色支持 previousID 改名，删除默认角色时清理 default_agent', () => { ... });
it('identity 幂等：文件存在不覆盖，instructions 不重复追加', () => { ... });
```

- [ ] **Step 2: 运行测试确认失败**

Run: `bun run test -- packages/kernel/test/config-api.test.ts`
Expected: FAIL。

- [ ] **Step 3: 实现**

- 从 `apps/web/src/core/lib/defaultAgents.ts` 和 `apps/web/src/core/lib/laneConfig.ts` 拷入 `DEFAULT_AGENTS`、`LANE_IDENTITY` 的完整文案。
- `writeAgent`：项目层 `agents[id]` 写 `{ mode:'primary', ...patch }`，`previousID` 时删旧条目；`deleteAgent` 同时删除 `default_agent` 指向。
- `seedAgents`：项目层只补缺失 id，返回数量。
- `ensureIdentity`：`identityPath = join(dirname(configPath), 'lane-identity.md')`；不存在才写；读取全局配置，若 `instructions` 不含绝对路径则追加；返回路径。
- 路由参数用 DTO 校验，`templates` 返回 `{ data: DEFAULT_AGENTS }`。

- [ ] **Step 4: 运行测试确认通过**

Run: `bun run test -- packages/kernel/test/config-api.test.ts`
Expected: PASS。

- [ ] **Step 5: Commit**

```bash
git add packages/kernel/src/defaults.ts packages/kernel/src/configApi.ts packages/kernel/src/server.ts packages/kernel/test/config-api.test.ts
git commit -m "feat(kernel): 角色模板、角色写入与身份指令接口"
```

---

### Task 6: 内核文件 list / 二进制写入

**Files:**

- Modify: `packages/kernel/src/server.ts`
- Test: `packages/kernel/test/server.test.ts`

**Interfaces:**

- `GET /v1/files/list?location=&dir=` → `{ entries: FileEntry[] }`，目录优先、名称排序。
- `POST /v1/files/bytes?location=&path=` body `{ data: base64 }`，上限 10MB。

- [ ] **Step 1: 写失败测试**

```ts
it('files/list 列目录、目录优先排序，越界 400', async () => { ... });
it('files/bytes 写入二进制并可读回，base64 解码正确', async () => { ... });
it('files/bytes 拒绝 ../ 与超过 10MB 的请求', async () => { ... });
```

- [ ] **Step 2: 运行测试确认失败**

Run: `bun run test -- packages/kernel/test/server.test.ts`
Expected: FAIL（404/方法不存在）。

- [ ] **Step 3: 实现路由**

`list` 使用 `resolveWithin(location, dir)` + `readdir({ withFileTypes: true })`，路径用 `posix` 相对路径；`bytes` 用 `resolveWithin` 后 `writeFile(target, Buffer.from(data, 'base64'))`，`Buffer.byteLength(data,'base64') > 10*1024*1024` 返回 400。

- [ ] **Step 4: 运行测试确认通过**

Run: `bun run test -- packages/kernel/test/server.test.ts`
Expected: PASS。

- [ ] **Step 5: Commit**

```bash
git add packages/kernel/src/server.ts packages/kernel/test/server.test.ts
git commit -m "feat(kernel): 文件列表与二进制写入接口"
```

---

### Task 7: 内核技能保存与技能信息

**Files:**

- Modify: `packages/kernel/src/skills.ts`
- Modify: `packages/kernel/src/server.ts`
- Test: `packages/kernel/test/skills.test.ts`

**Interfaces:**

- 在 `skills.ts` 增加：

```ts
export type SaveSkillInput = {
  name: string;
  description: string;
  body: string;
  overwrite?: boolean;
};
export type SaveSkillResult =
  | { ok: true; path: string }
  | { ok: false; reason: 'invalid' | 'managed' | 'exists' | 'symlink'; message?: string };
export async function saveSkill(root: string, input: SaveSkillInput): Promise<SaveSkillResult>;
export function skillInfo(root: string): { root: string; agentDesktopBin: string | null };
```

- `GET /v1/skills` 响应增加 `root`、`agentDesktopBin`；`POST /v1/skills` 保存。

- [ ] **Step 1: 写失败测试**

把 `apps/desktop/src/ipc/skills.ts` 的关键规则转成内核测试：

```ts
it('保存合法技能，frontmatter 使用 JSON 引号描述', async () => { ... });
it('受管技能 / .installed / 同名未覆盖 / 软链接均拒绝', async () => { ... });
it('skillInfo 返回 root 与 agentDesktopBin（不存在时 null）', () => { ... });
```

- [ ] **Step 2: 运行测试确认失败**

Run: `bun run test -- packages/kernel/test/skills.test.ts`
Expected: FAIL。

- [ ] **Step 3: 实现**

把 `apps/desktop/src/ipc/skills.ts` 的校验与写入逻辑迁入 `skills.ts`，路径校验用 `resolveWithin(root, name)`，软链接用 `lstat`；`agentDesktopBin` 按 `join(root, 'agent-desktop', 'bin', platform === 'win32' ? 'agent-desktop.exe' : 'agent-desktop')` 探测存在。路由用 `SaveSkillRequestSchema` 校验。

- [ ] **Step 4: 运行测试确认通过**

Run: `bun run test -- packages/kernel/test/skills.test.ts`
Expected: PASS。

- [ ] **Step 5: Commit**

```bash
git add packages/kernel/src/skills.ts packages/kernel/src/server.ts packages/kernel/test/skills.test.ts
git commit -m "feat(kernel): 技能保存与技能信息接口"
```

---

### Task 8: 内核 `/v1/info`

**Files:**

- Modify: `packages/kernel/src/server.ts`
- Test: `packages/kernel/test/server.test.ts`

**Interfaces:**

- `GET /v1/info` → `{ cwd, platform: process.platform, arch: process.arch }`；`cwd` 取
  `opts.defaultLocation`，若它是文件系统根目录（`dirname(cwd) === cwd`）则返回空串，
  与旧 `app:info` 行为一致。

- [ ] **Step 1: 写失败测试**

```ts
it('/v1/info 返回 defaultLocation、platform、arch', async () => {
  // 断言 cwd 等于 start() 的 root，platform/arch 非空
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `bun run test -- packages/kernel/test/server.test.ts`
Expected: FAIL（404）。

- [ ] **Step 3: 实现路由**

在认证中间件之后注册 `GET /v1/info`，用 `InfoResponseSchema` 形状返回。

- [ ] **Step 4: 运行测试确认通过**

Run: `bun run test -- packages/kernel/test/server.test.ts`
Expected: PASS。

- [ ] **Step 5: Commit**

```bash
git add packages/kernel/src/server.ts packages/kernel/test/server.test.ts
git commit -m "feat(kernel): 增加 /v1/info"
```

---

### Task 9: Web `laneConfig` 迁移到 `client.config`

**Files:**

- Modify: `apps/web/src/core/lib/laneConfig.ts`
- Modify: `apps/web/test/lane-config.test.ts`
- Delete: `apps/web/test/seed-identity-app.test.ts`

**Interfaces:**

- Consumes: Task 3 的 `client.config.*`。
- `loadModelConfig(client)` → `client.config.read({ layer: 'global' })`；
- `seedLaneIdentity(client)` → `client.config.ensureIdentity()`；
- `seedDefaultAgents(client, location)` → `client.config.seedAgents({ location })`；
- `saveAgentConfig`/`deleteAgentConfig` → `putAgent`/`deleteAgent`；
- `saveModelConfig`/`deleteProviderModel` 由调用方改用 `putModel`/`patchModel`/`deleteModel`，本任务删除它们。

- [ ] **Step 1: 改写测试**

`lane-config.test.ts` 用 mock `Client`（只实现 `config`），断言：

```ts
it('loadModelConfig 读取全局层（layer=global），不读项目层', async () => {
  // mock client.config.read，断言收到 { layer: 'global' }
});
it('seedLaneIdentity 调用 ensureIdentity', async () => { ... });
it('seedDefaultAgents 调用 seedAgents({ location })', async () => { ... });
it('saveAgentConfig 调用 putAgent，previousID 透传', async () => { ... });
```

删除 `seed-identity-app.test.ts`（appBridge 分支不存在）。

- [ ] **Step 2: 运行测试确认失败**

Run: `bun run test -- apps/web/test/lane-config.test.ts`
Expected: FAIL。

- [ ] **Step 3: 重写 `laneConfig.ts`**

删掉 `appBridge`、`CONFIG_PATH` 读写和 `LANE_IDENTITY` 常量；保留 `configuredModelValues`、`withModelReasoningEffort` 等纯函数（若不再被使用则一并删除）。所有写操作调用 `client.config`。

- [ ] **Step 4: 运行测试与类型检查**

Run: `bun run test -- apps/web/test/lane-config.test.ts && npx tsc -p apps/web/tsconfig.json --noEmit`
Expected: PASS。

- [ ] **Step 5: Commit**

```bash
git add apps/web/src/core/lib/laneConfig.ts apps/web/test/lane-config.test.ts
git rm apps/web/test/seed-identity-app.test.ts
git commit -m "refactor(web): 配置读写改走内核接口"
```

---

### Task 10: Web 模型/角色消费方迁移

**Files:**

- Modify: `apps/web/src/core/components/CustomModelModal.tsx`
- Modify: `apps/web/src/core/components/ModelPicker.tsx`
- Modify: `apps/web/src/core/components/AgentPicker.tsx`
- Delete: `apps/web/src/core/lib/defaultAgents.ts`（模板改从内核拉取）

**Interfaces:**

- Consumes: `client.config.putModel/patchModel/deleteModel/agentTemplates/putAgent/deleteAgent/seedAgents`。

- [ ] **Step 1: 写失败测试**

在 `apps/web/test/lane-config.test.ts` 或新测试中断言模板映射与模型 patch 参数（可用 mock client）：

```ts
it('模型编辑使用 putModel，之前 modelID 作为 previousModelID', async () => { ... });
it('推理强度修改使用 patchModel({ reasoningEffort })', async () => { ... });
it('AgentPicker 从 agentTemplates 获取模板，不再引用本地 DEFAULT_AGENTS', async () => { ... });
```

- [ ] **Step 2: 运行测试确认失败**

Run: `bun run test -- apps/web/test/lane-config.test.ts`
Expected: FAIL。

- [ ] **Step 3: 改组件**

- `CustomModelModal.save()`：删除读整份配置 + 写回的代码，改为一次 `client.config.putModel({ providerID, modelID, previousModelID: editing?.modelID !== modelID ? editing?.modelID : undefined, provider: { name, package:'openai-compatible', env, settings:{baseURL, ...(key?{apiKey:key}:{})} }, model:{ name:mid, settings:{supportsDeveloperRole:false}, capabilities:{input: vision?['text','image']:['text']} } })`。
- `ModelPicker` 的推理强度修改改用 `client.config.patchModel({ providerID, modelID, model:{ reasoningEffort: effort==='auto'?null:effort } })`。
- 删除模型改用 `client.config.deleteModel`。
- `AgentPicker` 首次连接仍调用 `client.config.seedAgents({ location })`；模板列表用 `client.config.agentTemplates()` 替代 `DEFAULT_AGENTS`；自定义角色保存/删除用 `putAgent`/`deleteAgent`。
- 删除 `defaultAgents.ts` 并清理 import。

- [ ] **Step 4: 运行测试与类型检查**

Run: `bun run test -- apps/web/test/lane-config.test.ts && npx tsc -p apps/web/tsconfig.json --noEmit`
Expected: PASS。

- [ ] **Step 5: Commit**

```bash
git add apps/web/src/core/components apps/web/src/core/lib apps/web/test
git rm apps/web/src/core/lib/defaultAgents.ts
git commit -m "refactor(web): 模型与角色编辑改走语义接口"
```

---

### Task 11: Web 附件、技能保存、启动 info 与 socket 清理

**Files:**

- Modify: `apps/web/src/core/hooks/useAttachments.tsx`
- Modify: `apps/web/src/core/components/SaveSkillModal.tsx`
- Modify: `apps/web/src/web/App.tsx`
- Modify: `apps/web/src/web/Connect.tsx`（如默认目录来源变化）
- Modify: `apps/web/src/core/lib/socket.ts`
- Test: `apps/web/test/skill-draft.test.ts` 或新增组件测试（可用 mock client）

**Interfaces:**

- Consumes: `client.file.list/writeBytes`、`client.skill.list/save`、`client.info`。

- [ ] **Step 1: 写失败测试**

```ts
it('附件通过 client.file 列举与写入，不再调用 appBridge.fs', async () => { ... });
it('技能保存调用 client.skill.save，info 来自 skill.list', async () => { ... });
it('App 用 client.info 获取 cwd', async () => { ... });
```

- [ ] **Step 2: 运行测试确认失败**

Run: `bun run test -- apps/web/test`
Expected: FAIL 或 TypeScript 报错。

- [ ] **Step 3: 迁移调用**

- `useAttachments`：`client.file.list({location: directory})`，写入把 `Uint8Array` 交给 `client.file.writeBytes`。
- `SaveSkillModal`：`info` 从 `client.skill.list()` 的 `agentDesktopBin` 获取；保存用 `client.skill.save`。
- `App.tsx`：删除 `appBridge.info()`；拿到 `localService` 后创建临时 client，
  `await client.info()` 取 `cwd`。`Connect.tsx` 的 `initial` 仍由 App 传入，不再自己取 info。
- `socket.ts`：删除 `serverHealth` 调用与 `BASE_URL` 健康检查日志；局域网相关逻辑保持。
- 页面里的 `!!appBridge` 只用于目录选择、打开文件夹等桌面入口。

- [ ] **Step 4: 运行测试、类型检查与全量测试**

Run: `bun run test && npx tsc -p apps/web/tsconfig.json --noEmit && npx tsc -p apps/web/tsconfig.test.json --noEmit`
Expected: 全部 PASS。

- [ ] **Step 5: Commit**

```bash
git add apps/web/src
git commit -m "refactor(web): 附件、技能与应用信息改走内核接口"
```

---

### Task 12: 删除桌面端 IPC，收缩 preload / bridge

**Files:**

- Delete: `apps/desktop/src/ipc/fs.ts`
- Delete: `apps/desktop/src/ipc/exec.ts`
- Delete: `apps/desktop/src/ipc/skills.ts`
- Delete: `apps/desktop/src/ipc/config.ts`
- Delete: `apps/desktop/src/ipc/health.ts`（ping/info/serverHealth 全部移除）
- Modify: `apps/desktop/src/ipc/index.ts`
- Modify: `apps/desktop/src/preload.cts`
- Modify: `apps/web/src/core/lib/bridge.ts`
- Modify: `apps/desktop/scripts/*`（如引用被删通道）

**Interfaces:**

- `window.appBridge` 只剩：`localService`、`selectDirectory`、`openPath`、`lan.start/setCode/stop`。

- [ ] **Step 1: 写/更新检查**

在 `apps/desktop/scripts/embedded.check.mjs` 或新增断言中检查 preload 暴露的 key 只有上述 4 组。若没有现成测试，至少运行 `bun run check:embedded` 并确认旧通道不再被调用。

- [ ] **Step 2: 运行检查确认失败**

Run: `cd apps/desktop && bun run check:embedded`
Expected: FAIL（如果脚本断言旧通道）或现有通过但后续类型检查失败。

- [ ] **Step 3: 删除通道**

删除 5 个 IPC 文件及 `registerIpc()` 中的注册；`preload.cts` 移除 fs/exec/skills/config/app 方法；`bridge.ts` 的 `AppBridge` 只保留例外接口和类型；`apps/web` 中残留的 `appBridge.fs/skills/config/info/serverHealth` 全部清空（用 `grep -rn "appBridge\." apps/web/src` 验证）。

- [ ] **Step 4: 类型检查与桌面检查**

Run: `npx tsc -p apps/desktop/tsconfig.json --noEmit && npx tsc -p apps/web/tsconfig.json --noEmit && cd apps/desktop && bun run check:embedded`
Expected: 全部通过。

- [ ] **Step 5: Commit**

```bash
git add apps/desktop apps/web/src/core/lib/bridge.ts
git commit -m "refactor(desktop): 删除文件/配置/技能 IPC，仅保留桌面例外"
```

---

### Task 13: 文档与端到端验证

**Files:**

- Modify: `CLAUDE.md`
- Modify: `README.md`

**Interfaces:**

- 无新接口。

- [ ] **Step 1: 更新文档**

CLAUDE.md：

- Node 能力（IPC）章节：只列 `service:local`、`dialog:selectDirectory`、`shell:openPath`、`lan:*`。
- Architecture/data flow：配置/文件/技能走 `/v1`；模型/身份全局、角色项目级；共享 `lane-client`。
  README：
- 代码结构增加 `packages/lane-client`、`lane-protocol/src/api`；
- 功能/配置章节说明浏览器版写入内核全局配置。

- [ ] **Step 2: 端到端验证**

```bash
bun run build:main
LANE_CONFIG=/tmp/lane-e2e/lane.json LANE_DATA_DIR=/tmp/lane-e2e/data node dist/kernel.mjs
```

在另一个终端用打印的 URL/token：

```bash
curl -H "Authorization: Bearer $TOKEN" "$URL/v1/info"
curl -H "Authorization: Bearer $TOKEN" "$URL/v1/config?location=/tmp/lane-e2e"
curl -X PUT -H "Authorization: Bearer $TOKEN" -H 'content-type: application/json' \
  -d '{"provider":{"settings":{"baseURL":"https://example.com","apiKey":"k"}},"model":{"name":"m"}}' \
  "$URL/v1/config/models/test/m"
curl -X POST -H "Authorization: Bearer $TOKEN" -H 'content-type: application/json' \
  -d '{"name":"demo","description":"d","body":"# Demo"}' "$URL/v1/skills"
```

Expected：`/v1/info` 返回 cwd/platform/arch；配置可读且包含新模型；技能写入 `~/.agents/skills/demo/SKILL.md` 或测试用 skillsRoot。

- [ ] **Step 3: 全量检查**

Run: `bun run test && npx tsc -p apps/web/tsconfig.json --noEmit && npx tsc -p apps/web/tsconfig.test.json --noEmit && npx tsc --noEmit -p packages/kernel/tsconfig.json && npx tsc -p apps/desktop/tsconfig.json --noEmit`
Expected: 全部通过。

- [ ] **Step 4: Commit**

```bash
git add CLAUDE.md README.md
git commit -m "docs: 更新页面能力收口后的架构说明"
```
