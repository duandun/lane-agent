# Lane 内核 M3a：核心能力 实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 让 Lane 内核支持多工作区、模型/角色/技能选择、question 表单、压缩、step 元数据、文件/生成接口、CORS，并能在 Electron utilityProcess 里内嵌启动。

**Architecture:** 配置按 `lane.json`（全局 + `<location>/.lane/lane.json`）合并；server 按请求的 `location` 解析工具根、模型目录、角色和技能。消息写入从整段替换改为按 id 合并；assistant 通过 `messageMetadata` 把 step/output/error/compaction 流回客户端。AI SDK 7 的 `pruneMessages`/`prepareStep` 用于上下文裁剪，摘要与 question 表单由内核自己实现。

**Tech Stack:** TypeScript ESM · `ai@^7`（ToolLoopAgent / UIMessage / pruneMessages）· `@ai-sdk/openai-compatible` · express 5 · zod · `node:sqlite` · vitest

**Spec:** `docs/superpowers/specs/2026-12-02-kernel-m3-parity-design.md`

## Global Constraints

- **优先用 AI SDK 现有 API**：消息校验用 `safeValidateUIMessages`，消息转换用 `convertToModelMessages`，裁剪用 `pruneMessages`/`prepareStep`，step 用 `onStepStart/onStepFinish`，流式元数据用 `messageMetadata`，模型解析用 `createProviderRegistry` + `createOpenAICompatible`。不要重造这些能力。
- 运行时是 Node，不是 bun：DB 代码用 `node:sqlite`；`bun run test` 由 Node 跑 vitest。
- 配置只读 `lane.json`：全局 `<userData>/lane/lane.json`（手动启动默认 `~/.config/lane/lane.json`），项目 `<location>/.lane/lane.json`。不读任何 `opencode.json`。
- 模型目录只接受 `package` 含 `openai-compatible` 的供应商；`apiKey` 取配置或 `env` 声明的环境变量。
- 所有 location、文件路径、技能路径都要 `realpath` + 边界校验；技能 id 匹配 `^[a-z0-9][a-z0-9-]{0,63}$`。
- 旧历史不迁移：`lane.db` 从空库开始，删除 `migrate.ts` 与 `legacyDatabasePath`。
- 注释与错误文案用中文；Prettier（单引号、100 列、ES5 trailing comma）；不 import `@opencode/*`。
- 每轮消息上限 500 条（客户端 body），DB 内完整历史不受这个上限限制。
- 测试文件放 `packages/kernel/test/*.test.ts`，由根 vitest 运行。

## Review Focus

1. **分页历史不丢**：客户端只带最近 200 条时，`/v1/chat` 必须保留未发送的旧行；重新生成才允许截断。
2. **服务端元数据不被覆盖**：steps/output/error/compaction 必须经 `messageMetadata` 流回客户端；下一轮客户端回传时不能把它们洗掉。
3. **工作区隔离**：同一会话的 write/bash 只能落在它自己的 `location`；换工作区不能串根。
4. **路径越界**：`/v1/files`、技能正文、instructions 的 `../`、绝对路径和软链接逃逸都要拒绝。
5. **表单生命周期**：abort、删会话、断线、重复回复都不能留下永远挂起的 Promise 或误结算。

---

### Task 1: 协议 DTO

**Files:**
- Modify: `packages/lane-protocol/src/schemas.ts`
- Modify: `packages/lane-protocol/src/types.ts`
- Test: `packages/lane-protocol/test/schemas.test.ts`（新建）

**Interfaces:**
- Produces（后续任务依赖）:
  - `ModelRefSchema` / `ModelRef = { providerID: string; id: string }`
  - `LaneModelInfoSchema` / `LaneModelInfo`
  - `AgentInfoSchema` / `AgentInfo`
  - `SkillInfoSchema` / `SkillInfo`
  - `LaneStepSchema` / `LaneStep`
  - `LaneFormValueSchema` / `LaneFormValue`
  - `LaneFormFieldSchema` / `LaneFormField`
  - `LaneFormSchema` / `LaneForm`
  - `LaneFormAnswerSchema` / `LaneFormAnswer`
  - `LaneMessageMetadata`（`types.ts` 的 TS 类型）
  - `LaneMessage = UIMessage<LaneMessageMetadata>`

- [ ] **Step 1: 写失败测试**

```ts
import { describe, expect, it } from 'vitest';
import {
  AgentInfoSchema, LaneFormAnswerSchema, LaneFormSchema, LaneModelInfoSchema,
  LaneStepSchema, ModelRefSchema, SkillInfoSchema,
} from '../src/schemas';

describe('M3 DTO', () => {
  it('解析模型/角色/技能', () => {
    expect(ModelRefSchema.parse({ providerID: 'p', id: 'm' })).toEqual({ providerID: 'p', id: 'm' });
    expect(LaneModelInfoSchema.parse({
      id: 'm', name: 'M', provider: 'p',
      capabilities: { input: ['text'] }, limit: { context: 1, output: 1 },
      cost: { input: 0, output: 0 },
    }).id).toBe('m');
    expect(AgentInfoSchema.parse({ id: 'a', name: 'A' }).id).toBe('a');
    expect(SkillInfoSchema.parse({ id: 's', name: 'S', description: '' }).id).toBe('s');
  });

  it('解析 step 与表单，非法字段被拒绝', () => {
    expect(LaneStepSchema.parse({
      index: 0, started: 1, tokens: { input: 1, output: 2, total: 3 }, cost: 0,
    }).index).toBe(0);
    const form = {
      id: 'f', sessionID: 's', title: '问题',
      fields: [{ key: 'q0', type: 'string', custom: true }],
    };
    expect(LaneFormSchema.parse(form).fields[0].key).toBe('q0');
    expect(LaneFormAnswerSchema.parse({ formID: 'f', answer: { q0: 'x' } }).formID).toBe('f');
    expect(() => LaneFormSchema.parse({ ...form, fields: [{ key: 'q0', type: 'nope' }] })).toThrow();
  });
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `bun run test -- packages/lane-protocol/test/schemas.test.ts`
Expected: FAIL，`LaneModelInfoSchema` 等未导出。

- [ ] **Step 3: 实现 schema 与类型**

`schemas.ts` 用 zod 定义上述对象；`LaneFormFieldSchema` 的 `type` 只允许 `'string' | 'multiselect'`，`when` 为 `{ key, op: 'eq'|'neq', value: string|number|boolean }` 数组。`types.ts` 定义：

```ts
export type LaneMessageMetadata = {
  created: number;
  model?: ModelRef;
  agent?: string;
  steps?: LaneStep[];
  context?: string[];
  skills?: Array<{ id: string; name: string }>;
  compaction?: { reason: 'auto' | 'overflow'; before: number; after: number };
  output?: unknown;
  error?: LaneErrorBody;
  kind?: 'compaction';
};
export type LaneMessage = UIMessage<LaneMessageMetadata>;
```

- [ ] **Step 4: 跑测试与类型检查**

Run: `bun run test -- packages/lane-protocol/test/schemas.test.ts && npx tsc -p packages/kernel/tsconfig.json`
Expected: PASS，tsc 无错误。

- [ ] **Step 5: Commit**

```bash
git add packages/lane-protocol
git commit -m "feat(kernel): M3 协议 DTO（模型/角色/技能/表单/step）"
```

---

### Task 2: 配置合并与 location 解析

**Files:**
- Create: `packages/kernel/src/config.ts`
- Create: `packages/kernel/src/locations.ts`
- Test: `packages/kernel/test/config.test.ts`
- Test: `packages/kernel/test/locations.test.ts`

**Interfaces:**
- Produces:
  - `type ProviderConfig = { name?: string; package?: string; npm?: string; env?: string[]; settings?: { baseURL?: string; apiKey?: string }; options?: { baseURL?: string; apiKey?: string }; models?: Record<string, ModelConfig> }`
  - `type ModelConfig = { name?: string; modelID?: string; capabilities?: { input?: Array<'text'|'image'> }; limit?: { context?: number; output?: number }; cost?: { input?: number; output?: number } }`
  - `type AgentConfig = { name?: string; description?: string; system?: string; mode?: string; hidden?: boolean; model?: string | { providerID: string; model: string } }`
  - `type LaneConfig = { providers?: Record<string, ProviderConfig>; agents?: Record<string, AgentConfig>; instructions?: string[]; model?: string; default_agent?: string }`
  - `type LoadedConfig = { config: LaneConfig; instructionPaths: string[] }`
  - `loadLaneConfig(input: { globalPath: string; location: string }): LoadedConfig`
  - `readInstructions(paths: string[]): Promise<string[]>`
  - `resolveLocation(input: string): Promise<string>`（抛 `LocationError`）
  - `class LocationError extends Error`

- [ ] **Step 1: 写失败测试**

config.test.ts：临时目录写 global/project 两份 lane.json，断言：
- project 的 `model` 覆盖 global；`agents` 按 id 合并；`providers` 的 `models` 按键深度合并。
- `instructions` 两份都保留，project 的相对路径解析到项目配置目录，global 的相对路径解析到全局配置目录。
- 非法 JSON 层只被忽略，另一层仍生效。
- 指令文件不存在时 `readInstructions` 跳过它。

locations.test.ts：
- 真实目录 resolve 成 realpath；
- `..` 相对路径、文件路径、不存在路径都抛 `LocationError`；
- symlink 目录 resolve 成目标 realpath。

- [ ] **Step 2: 跑测试确认失败**

Run: `bun run test -- packages/kernel/test/config.test.ts packages/kernel/test/locations.test.ts`
Expected: FAIL，模块不存在。

- [ ] **Step 3: 实现**

`loadLaneConfig` 逐层读取（global → project），解析失败 `console.error` 后跳过；合并时 `providers` 按 provider 键、`models` 再按键，`agents` 按 id；`model`/`default_agent` project 有值则覆盖；`instructions` 去重相加。每个配置层记住自己的目录，把相对 instruction 路径解析成绝对路径。

`resolveLocation`：`path.isAbsolute` 校验 → `stat` 必须是目录 → `realpath`；任何失败抛 `LocationError`。

- [ ] **Step 4: 跑测试与 tsc**

Run: `bun run test -- packages/kernel/test/config.test.ts packages/kernel/test/locations.test.ts && npx tsc -p packages/kernel/tsconfig.json`
Expected: PASS。

- [ ] **Step 5: Commit**

```bash
git add packages/kernel/src/config.ts packages/kernel/src/locations.ts packages/kernel/test/config.test.ts packages/kernel/test/locations.test.ts
git commit -m "feat(kernel): lane.json 配置合并与 location 解析"
```

---

### Task 3: 模型目录与模型工厂

**Files:**
- Modify: `packages/kernel/src/models.ts`
- Test: `packages/kernel/test/models.test.ts`

**Interfaces:**
- Consumes: Task 2 的 `LaneConfig`、`ProviderConfig`、`ModelConfig`
- Produces:
  - `type ModelEntry = { info: LaneModelInfo; baseURL: string; apiKey: string; upstreamID: string }`
  - `catalog(config: LaneConfig): ModelEntry[]`
  - `selectModel(entries: ModelEntry[], ref?: ModelRef): ModelEntry | undefined`
  - `defaultModelRef(config: LaneConfig, agent?: { model?: ModelRef }): ModelRef | undefined`
  - `createLanguageModel(entry: ModelEntry): LanguageModel`
  - `type ModelFactory = (entry: ModelEntry) => LanguageModel`

- [ ] **Step 1: 写失败测试**

覆盖：
- 两个供应商：`openai-compatible` 被收录，`anthropic` 被跳过。
- 缺 `baseURL` 或 `apiKey`/env 的供应商被跳过。
- 元数据优先级：模型配置 `name/limit` > 静态表 > 默认（200k context、50k output、cost 0）。
- `modelID` 与目录键不同时，`upstreamID = modelID`。
- `defaultModelRef` 顺序：agent.model → config.model → 第一项。
- `selectModel` 命中/未命中。

- [ ] **Step 2: 跑测试确认失败**

Run: `bun run test -- packages/kernel/test/models.test.ts`
Expected: FAIL。

- [ ] **Step 3: 实现**

保留现有静态表作为元数据来源；重写 `catalog` 按配置生成 `ModelEntry`。默认 `createLanguageModel` 用 AI SDK 的 `createProviderRegistry` 把每个供应商包成 `createOpenAICompatible(...)`，再取 `registry.languageModel(\`${providerID}/${upstreamID}\`)`；不要手写模型 URL 拼接。

- [ ] **Step 4: 跑测试与 tsc**

Run: `bun run test -- packages/kernel/test/models.test.ts && npx tsc -p packages/kernel/tsconfig.json`
Expected: PASS。

- [ ] **Step 5: Commit**

```bash
git add packages/kernel/src/models.ts packages/kernel/test/models.test.ts
git commit -m "feat(kernel): 从 lane.json 构建模型目录并按请求选模型"
```

---

### Task 4: 角色与技能

**Files:**
- Create: `packages/kernel/src/agents.ts`
- Create: `packages/kernel/src/skills.ts`
- Test: `packages/kernel/test/agents.test.ts`
- Test: `packages/kernel/test/skills.test.ts`

**Interfaces:**
- Produces:
  - `type ResolvedAgent = { info: AgentInfo; system?: string; model?: ModelRef }`
  - `listAgents(config: LaneConfig): AgentInfo[]`
  - `resolveAgent(config: LaneConfig, id?: string): ResolvedAgent | undefined`
  - `type SkillEntry = { info: SkillInfo; path: string }`
  - `listSkills(root?: string): SkillEntry[]`（默认 `join(homedir(), '.agents', 'skills')`）
  - `parseSkillMarkdown(text: string): { name?: string; description: string; body: string }`
  - `readSkill(entry: SkillEntry): Promise<string>`（去 frontmatter、上限 256KB）
  - `resolveSkills(ids: string[], root?: string): Promise<Array<{ id: string; name: string; text: string }>>`（缺失抛 `SkillNotFoundError`）
  - `class SkillNotFoundError extends Error`

- [ ] **Step 1: 写失败测试**

agents.test.ts：
- `mode: 'subagent'`、`hidden: true` 被过滤；
- `model: 'p/m'` 与 `{ providerID: 'p', model: 'm' }` 都解析成 `{ providerID: 'p', id: 'm' }`；
- `default_agent` 生效，未知 id 返回 undefined。

skills.test.ts：临时目录造三个技能：
- 单行 description；
- `>` 块标量 description；
- `|` 块标量；
断言 `listSkills` 的 id/name/description、`readSkill` 不含 frontmatter、`resolveSkills(['a','b'])` 顺序一致；非法 id（`../x`）被忽略；超过 256KB 抛错；缺技能抛 `SkillNotFoundError`。

- [ ] **Step 2: 跑测试确认失败**

Run: `bun run test -- packages/kernel/test/agents.test.ts packages/kernel/test/skills.test.ts`
Expected: FAIL。

- [ ] **Step 3: 实现**

frontmatter 只手工解析 `name`/`description`：去掉首尾 `---` 行，支持 `key: value`、引号、`>`/`|` 后续缩进行；不引入 YAML 依赖。

- [ ] **Step 4: 跑测试与 tsc**

Run: `bun run test -- packages/kernel/test/agents.test.ts packages/kernel/test/skills.test.ts && npx tsc -p packages/kernel/tsconfig.json`
Expected: PASS。

- [ ] **Step 5: Commit**

```bash
git add packages/kernel/src/agents.ts packages/kernel/src/skills.ts packages/kernel/test/agents.test.ts packages/kernel/test/skills.test.ts
git commit -m "feat(kernel): 角色解析与 ~/.agents/skills 技能加载"
```

---

### Task 5: 消息合并、created 与索引

**Files:**
- Modify: `packages/kernel/src/db.ts`
- Test: `packages/kernel/test/db.test.ts`

**Interfaces:**
- Produces:
  - `class MessageNotFoundError extends Error`
  - `mergeMessages(db, sessionID, messages: UIMessage[], options?: { truncateAfter?: string; authoritativeMetadata?: boolean }): void`
  - `listAllMessages(db, sessionID): UIMessage[]`

- [ ] **Step 1: 写失败测试**

在 `db.test.ts` 追加：
- 先 append 3 条，再 `mergeMessages` 只传第 2、3 条 → 第 1 条仍在，顺序不变。
- 同 id 传入新文本 → 行被更新，seq 不变。
- `truncateAfter` 指向第 1 条 → 第 2、3 条删除；id 不存在抛 `MessageNotFoundError`。
- `authoritativeMetadata: false` 时，客户端带来的 `metadata.steps` 不覆盖已有的 `steps`；`true` 时覆盖。
- `listMessages`/`listAllMessages` 给没有 `metadata.created` 的行补 DB 的 `created`。
- `PRAGMA index_list('session')` 含 `session_location_updated`。

- [ ] **Step 2: 跑测试确认失败**

Run: `bun run test -- packages/kernel/test/db.test.ts`
Expected: FAIL。

- [ ] **Step 3: 实现**

`mergeMessages` 在一个事务里：`truncateAfter` 先查 seq 并删除更大行；每条消息按 `(session_id,id)` upsert，新行 seq = max+1、created = Date.now()；metadata 合并规则按 `authoritativeMetadata`。`openDatabase` 建表语句后追加 `CREATE INDEX IF NOT EXISTS session_location_updated ON session(location, updated)`。

- [ ] **Step 4: 跑测试与 tsc**

Run: `bun run test -- packages/kernel/test/db.test.ts && npx tsc -p packages/kernel/tsconfig.json`
Expected: PASS。

- [ ] **Step 5: Commit**

```bash
git add packages/kernel/src/db.ts packages/kernel/test/db.test.ts
git commit -m "feat(kernel): 消息按 id 合并、截断与 created 元数据"
```

---

### Task 6: server 基础（options/location/目录路由）

**Files:**
- Modify: `packages/kernel/src/server.ts`
- Modify: `packages/kernel/src/index.ts`
- Test: `packages/kernel/test/server.test.ts`
- Test: `packages/kernel/test/e2e.test.ts`

**Interfaces:**
- Produces:
  - `type Summarizer = (input: { model: LanguageModel; prompt: string; signal?: AbortSignal }) => Promise<string>`
  - `type LaneServerOptions = { token: string; databasePath: string; configPath: string; defaultLocation: string; cors?: string[]; modelFactory?: ModelFactory; summarize?: Summarizer; skillsRoot?: string }`（`skillsRoot` 只给测试注入，默认 `~/.agents/skills`）
  - `GET /v1/models?location=`
  - `GET /v1/agents?location=`
  - `GET /v1/skills?location=`
  - `GET /v1/locations/resolve?path=`
  - `POST /v1/sessions { location?, title? }`
  - `GET /v1/sessions?location=`
  - `/v1/chat` 接受 `model?: ModelRef`

- [ ] **Step 1: 更新测试 helper 并写失败测试**

把 `server.test.ts`/`e2e.test.ts` 的 `start()` 改成：

```ts
async function writeConfig(root: string, providers = ['test'], model = 'test/m') {
  const configPath = join(root, 'lane.json');
  await writeFile(configPath, JSON.stringify({
    providers: Object.fromEntries(providers.map((p) => [p, {
      package: 'openai-compatible',
      settings: { baseURL: 'http://test', apiKey: 'k' },
      models: { m: { name: 'Mock' } },
    }])),
    model,
  }));
  return configPath;
}
```

`createLaneServer({ token, databasePath, configPath, defaultLocation: root, modelFactory: () => model as LanguageModel })`。新增断言：
- 不带 location 建会话用 `defaultLocation`；相对路径/文件路径/不存在路径 → 400 `workspace`。
- 两个目录建会话，`GET /v1/sessions?location=A` 只返回 A。
- `GET /v1/locations/resolve?path=<symlink>` 返回 realpath。
- `/v1/models?location=` 返回配置里的 `test/m`；`/v1/agents` 返回配置 agents；`/v1/skills` 返回临时 HOME 下的技能（测试通过 `HOME` 环境变量或显式 root 注入？技能 root 用 `homedir()`，测试用 `vi.stubEnv('HOME', tmp)` 或给 `LaneServerOptions.skillsRoot?`；采用后者：新增可选 `skillsRoot`，默认 `~/.agents/skills`）。
- 未知 `model` → 400 `invalid-request`。

- [ ] **Step 2: 跑测试确认失败**

Run: `bun run test -- packages/kernel/test/server.test.ts packages/kernel/test/e2e.test.ts`
Expected: FAIL。

- [ ] **Step 3: 实现**

去掉 `root`/`model`，加入 `configPath/defaultLocation/modelFactory/summarize/skillsRoot`。每次请求用 `resolveLocation` 得到 canonical location；`/v1/chat` 用会话的 `location` 作为工具根并选模型（`body.model` → agent.model → config.model → 第一项），暂时保留 `replaceMessages` 落库语义，Task 8 再改合并。消息形状校验用 `safeValidateUIMessages({ messages })`，不要再手写 `uiMessageSchema.safeParse` 循环。

- [ ] **Step 4: 跑测试与 tsc**

Run: `bun run test -- packages/kernel/test/server.test.ts packages/kernel/test/e2e.test.ts && npx tsc -p packages/kernel/tsconfig.json`
Expected: PASS。

- [ ] **Step 5: Commit**

```bash
git add packages/kernel/src/server.ts packages/kernel/src/index.ts packages/kernel/test/server.test.ts packages/kernel/test/e2e.test.ts
git commit -m "feat(kernel): server 按 location 服务模型/角色/技能"
```

---

### Task 7: runChat 的 instructions、step 元数据与工具上下文

**Files:**
- Modify: `packages/kernel/src/tools.ts`
- Modify: `packages/kernel/src/agent.ts`
- Modify: `packages/kernel/src/index.ts`
- Create: `packages/kernel/src/forms.ts`（本任务只放 `AskForm` 类型，实现留到 Task 9）
- Test: `packages/kernel/test/agent.test.ts`

**Interfaces:**
- Produces:
  - `type AskForm = (form: LaneForm, ctx: { formID: string; signal?: AbortSignal }) => Promise<LaneFormAnswer>`（`forms.ts`）
  - `type ToolContext = { toolCallId?: string; abortSignal?: AbortSignal }`
  - `KernelTool.execute(input: unknown, ctx?: ToolContext): Promise<unknown>`
  - `type RunChatInput = { sessionID: string; model: LanguageModel; modelRef: ModelRef; modelInfo: LaneModelInfo; root: string; messages: LaneMessage[]; instructions: string[]; agentID?: string; askForm?: AskForm; onError?: (error: unknown) => void; abortSignal?: AbortSignal }`
  - assistant `metadata.steps/model/agent/context/created`

- [ ] **Step 1: 写失败测试**

用 `MockLanguageModelV4` 跑两步（第一步 text，第二步 JSON 结构化输出）：
- `run.messages` 最后一条 assistant 的 `metadata.steps.length === 2`，每步有 `started/ended/tokens`，`model/agent/context` 正确。
- UI stream 里出现 `message-metadata` chunk，`finish` 后 metadata 含 steps。
- `instructions` 顺序是 `SYSTEM` → 传入的 identity → agent.system → 技能正文；mock 的 `doStream` 收到的 system 文本包含这些片段。
- `buildAgentTools` 把 `toolCallId/abortSignal` 传给 `execute`。

- [ ] **Step 2: 跑测试确认失败**

Run: `bun run test -- packages/kernel/test/agent.test.ts`
Expected: FAIL。

- [ ] **Step 3: 实现**

`buildAgentTools` 的 `execute: (input, options) => t.execute(input, { toolCallId: options.toolCallId, abortSignal: options.abortSignal })`。`runChat` 用 `onStepStart/onStepFinish` 收集 started/ended/finish/usage，`mergeTextStream` 在第一个 text/reasoning delta 记 `firstToken`；`toUIMessageStream` 传 `messageMetadata`，`start` 给 `{ created, model, agent, context }`，`finish` 给 `{ steps, output, error }`。成本按模型元数据计算。`prepareStep` 在估算超过 `limit.context - max(16k, 15%)` 时返回 `pruneMessages` 结果。

- [ ] **Step 4: 跑测试与 tsc**

Run: `bun run test -- packages/kernel/test/agent.test.ts && npx tsc -p packages/kernel/tsconfig.json`
Expected: PASS。

- [ ] **Step 5: Commit**

```bash
git add packages/kernel/src/tools.ts packages/kernel/src/agent.ts packages/kernel/src/index.ts packages/kernel/test/agent.test.ts
git commit -m "feat(kernel): 流式 step 元数据与 instructions 注入"
```

---

### Task 8: /v1/chat 合并历史、完整上下文与模型/角色/技能

**Files:**
- Modify: `packages/kernel/src/server.ts`
- Test: `packages/kernel/test/e2e.test.ts`
- Test: `packages/kernel/test/server.test.ts`

**Interfaces:**
- Consumes: Task 5 `mergeMessages/listAllMessages`；Task 7 `runChat`
- Produces:
  - `/v1/chat` body `{ sessionID?, messages, model?, agent?, skills?, truncateAfter? }`
  - 响应流携带 assistant 的 step 元数据；DB 中 assistant 元数据一致

- [ ] **Step 1: 写失败测试**

e2e.test.ts 新增：
- 建会话 → 发第 1 轮 → 再发第 2 轮，但 body 只带第 1 条的 user + 新 user（模拟分页窗口）→ 第 1 轮 assistant 仍在 DB。
- `truncateAfter` 指向第一轮 user → 第一轮 assistant 删除，重新生成后才出现新的 assistant；指向不存在的 id → 400 `invalid-request`。
- 两轮后关闭 server 重开，`GET messages` 的 assistant `metadata.steps` 仍在。
- `agent` 未知 → 400；`skills` 未知 → 400；`skills: ['x']` 时 mock 收到的 system 文本含该技能正文。
- `model: { providerID: 'test', id: 'm' }` 时 `modelFactory` 收到的 `entry.upstreamID` 正确。

- [ ] **Step 2: 跑测试确认失败**

Run: `bun run test -- packages/kernel/test/e2e.test.ts packages/kernel/test/server.test.ts`
Expected: FAIL。

- [ ] **Step 3: 实现**

`/v1/chat`：校验 body → `mergeMessages(clientHistory, { truncateAfter })` → `listAllMessages` 作为完整历史 → 组装 instructions（`SYSTEM` + `readInstructions` + agent.system + 技能正文）→ `runChat` → `mergeMessages(run.messages, { authoritativeMetadata: true })`。自动标题读 DB 第一条 user 消息。`model` 按 `body.model → agent.model → config.model → 目录第一项`。

- [ ] **Step 4: 跑测试与 tsc**

Run: `bun run test -- packages/kernel/test/e2e.test.ts packages/kernel/test/server.test.ts && npx tsc -p packages/kernel/tsconfig.json`
Expected: PASS。

- [ ] **Step 5: Commit**

```bash
git add packages/kernel/src/server.ts packages/kernel/test/e2e.test.ts packages/kernel/test/server.test.ts
git commit -m "feat(kernel): 聊天合并分页历史并按工作区注入模型/角色/技能"
```

---

### Task 9: question 表单

**Files:**
- Create: `packages/kernel/src/forms.ts`
- Modify: `packages/kernel/src/agent.ts`
- Modify: `packages/kernel/src/server.ts`
- Modify: `packages/kernel/src/index.ts`
- Test: `packages/kernel/test/forms.test.ts`
- Test: `packages/kernel/test/server.test.ts`

**Interfaces:**
- Produces:
  - `type AskForm = (form: LaneForm, ctx: { formID: string; signal?: AbortSignal }) => Promise<LaneFormAnswer>`
  - `QuestionInput` zod schema
  - `makeQuestionTool(ask: AskForm): KernelTool`
  - `toLaneForm(input, { id, sessionID }): LaneForm`
  - `POST /v1/sessions/:id/forms/:formID/reply`

- [ ] **Step 1: 写失败测试**

forms.test.ts：
- 两个问题（单选/多选）映射成 `q0/q1`，`type` 分别为 string/multiselect，`custom: true`。
- `makeQuestionTool` 的 `execute` 调用 `ask`，返回 `{ answers: string[][] }`；取消返回 `{ answers: [], canceled: true }`。

server.test.ts：
- mock 第一轮调用 `question` 工具（`toolCall('question', { questions: [...] })`）→ 流出现 `tool-question` 的 `input-available`；`POST reply` 后流继续，tool part 变 `output-available`，assistant 元数据能查到。
- 错误会话 → 404；重复回复 → 409；`cancel: true` 后工具返回取消文案。
- abort/删会话后回复 → 404。

- [ ] **Step 2: 跑测试确认失败**

Run: `bun run test -- packages/kernel/test/forms.test.ts packages/kernel/test/server.test.ts`
Expected: FAIL。

- [ ] **Step 3: 实现**

server 持有 `Map<formID, PendingForm>`；`askForm` 登记 Promise，abort 时结算取消；`/reply` 校验 `LaneFormAnswerSchema`、会话归属、pending 状态。`agent.ts` 在传入 `askForm` 时把 `question` 工具加进 `ToolSet`，不设 approval。删会话时结算该会话所有表单。

- [ ] **Step 4: 跑测试与 tsc**

Run: `bun run test -- packages/kernel/test/forms.test.ts packages/kernel/test/server.test.ts && npx tsc -p packages/kernel/tsconfig.json`
Expected: PASS。

- [ ] **Step 5: Commit**

```bash
git add packages/kernel/src/forms.ts packages/kernel/src/agent.ts packages/kernel/src/server.ts packages/kernel/src/index.ts packages/kernel/test/forms.test.ts packages/kernel/test/server.test.ts
git commit -m "feat(kernel): question 工具与表单回复"
```

---

### Task 10: 压缩与上游超长重试

**Files:**
- Create: `packages/kernel/src/compaction.ts`
- Modify: `packages/kernel/src/server.ts`
- Modify: `packages/kernel/src/agent.ts`
- Test: `packages/kernel/test/compaction.test.ts`
- Test: `packages/kernel/test/server.test.ts`

**Interfaces:**
- Produces:
  - `estimateTokens(messages: LaneMessage[], instructions: string[]): number`
  - `shouldCompact(tokens: number, limit: LaneModelInfo['limit']): boolean`
  - `compactHistory(input: { messages: LaneMessage[]; instructions: string[]; reason: 'auto'|'overflow'; keep?: number; summarize: (prompt: string, signal?: AbortSignal) => Promise<string>; signal?: AbortSignal }): Promise<{ messages: LaneMessage[]; before: number; after: number }>`
  - `stripCompaction(messages: LaneMessage[]): { messages: LaneMessage[]; summary?: string }`
  - `isContextOverflow(error: unknown): boolean`

- [ ] **Step 1: 写失败测试**

compaction.test.ts：
- 长历史 + 阈值 → 结果含一条 `role: 'system'`、`metadata.kind = 'compaction'` 的消息，后面正好 6 条原文；`before/after` 是数字。
- `summarize` 抛错 → 退化为 `[更早的 N 条消息已省略]` + 最近 6 条。
- `stripCompaction` 去掉 system 消息并返回摘要文本。

server.test.ts：
- 配置 `limit.context` 很小 + 长历史 → 第一轮前自动压缩，DB 出现 compaction 消息。
- 第一次模型调用抛 `APICallError` message 含 `context length exceeded`，第二次成功 → 响应成功、DB 有 compaction 消息；`isContextOverflow` 对普通错误返回 false。

- [ ] **Step 2: 跑测试确认失败**

Run: `bun run test -- packages/kernel/test/compaction.test.ts packages/kernel/test/server.test.ts`
Expected: FAIL。

- [ ] **Step 3: 实现**

摘要 prompt：中文、保留目标/决定/改动文件/未完成/错误结论、≤2000 字；工具输出先截 4k 字符。发送前先 `convertToModelMessages` + `pruneMessages({ reasoning: 'all', toolCalls: 'before-last-3-messages', emptyMessages: 'remove' })` 后估算。server 在 runChat 前按阈值压缩；`runChat` 的 `onError` 暴露原始错误，server 读取首个 UI chunk，若是 overflow 就取消、压缩、重跑一次。

- [ ] **Step 4: 跑测试与 tsc**

Run: `bun run test -- packages/kernel/test/compaction.test.ts packages/kernel/test/server.test.ts && npx tsc -p packages/kernel/tsconfig.json`
Expected: PASS。

- [ ] **Step 5: Commit**

```bash
git add packages/kernel/src/compaction.ts packages/kernel/src/server.ts packages/kernel/src/agent.ts packages/kernel/test/compaction.test.ts packages/kernel/test/server.test.ts
git commit -m "feat(kernel): 自动压缩与上游超长重试"
```

---

### Task 11: 文件、生成与 CORS

**Files:**
- Modify: `packages/kernel/src/server.ts`
- Test: `packages/kernel/test/server.test.ts`

**Interfaces:**
- Produces:
  - `GET /v1/files?location=&path=` → `{ content }`
  - `POST /v1/files?location=&path=` body `{ content }` → `{ ok: true }`
  - `POST /v1/generate?location=` body `{ model?, agent?, prompt, system? }` → `{ text }`
  - `LaneServerOptions.cors` 生效

- [ ] **Step 1: 写失败测试**

- 在 location 内写 `.lane/lane.json` 再读回；`path=../secret`、绝对路径、软链接逃逸都 400。
- 写超过 1MB → 400。
- `/v1/generate` 用 mock 的 `doGenerate` 返回 `{ text }`；未知 model/agent → 400；prompt 超过 64KB → 400。
- `OPTIONS /v1/chat` 带允许 Origin → 204 且 `Access-Control-Allow-Origin` 正确；未允许 Origin 不回该头。

- [ ] **Step 2: 跑测试确认失败**

Run: `bun run test -- packages/kernel/test/server.test.ts`
Expected: FAIL。

- [ ] **Step 3: 实现**

`/v1/files` 复用 `resolveWithin(location, path)`；只处理 UTF-8 文本。`/v1/generate` 用 `generateText`，按 location 解析模型/角色，`system` 参数拼进 instructions。CORS 中间件放在鉴权前，`OPTIONS` 直接 204。

- [ ] **Step 4: 跑测试与 tsc**

Run: `bun run test -- packages/kernel/test/server.test.ts && npx tsc -p packages/kernel/tsconfig.json`
Expected: PASS。

- [ ] **Step 5: Commit**

```bash
git add packages/kernel/src/server.ts packages/kernel/test/server.test.ts
git commit -m "feat(kernel): 文件读写、文本生成与 CORS"
```

---

### Task 12: 删除旧迁移、CLI 与 Electron 内嵌

**Files:**
- Delete: `packages/kernel/src/migrate.ts`
- Delete: `packages/kernel/test/migrate.test.ts`
- Create: `packages/kernel/src/embedded-host.ts`
- Modify: `packages/kernel/src/main.ts`
- Modify: `packages/kernel/src/server.ts`（移除迁移调用/字段）
- Modify: `packages/kernel/src/index.ts`
- Modify: `apps/desktop/src/embedded.ts`
- Modify: `apps/desktop/src/service.ts`
- Delete: `apps/desktop/src/embedded-host.ts`
- Modify: `apps/desktop/package.json`
- Modify: `apps/desktop/scripts/embedded.check.mjs`（如存在）
- Test: `packages/kernel/test/embedded-host.test.ts`（新建）

**Interfaces:**
- Produces:
  - `startLaneHost(input: { dataDir: string; cors: string[]; defaultLocation: string; skillsRoot?: string }): Promise<{ url: string; token: string; close: () => Promise<void> }>`
  - `embedded-host.ts` 的 parentPort 协议：`start` → `{ type: 'ready', url, token }`，`stop` → 退出
  - desktop `LocalService = { url: string; token: string }`

- [ ] **Step 1: 写失败测试 / 验证点**

删除 `migrate.test.ts`，确保全量测试不再引用它。`embedded-host.test.ts`：
- 在临时 `dataDir` 调 `startLaneHost`，`GET /v1/health` 200，`stop` 后端口释放；`lane.db`/`lane.json` 路径正确。
- 空目录启动成功（无迁移）。

desktop 检查：`bun run build:app` 生成 `dist-electron/lane-host.mjs`，不再有 `embedded-host.js`。

- [ ] **Step 2: 跑测试确认失败**

Run: `bun run test -- packages/kernel/test/embedded-host.test.ts`
Expected: FAIL。

- [ ] **Step 3: 实现**

`main.ts` 用 `LANE_CONFIG`/`LANE_DATA_DIR`/`process.cwd()` 调 `startLaneHost` 并打印 URL/token。`embedded-host.ts` 读 `process.parentPort`，`dataDir/lane.db` + `dataDir/lane.json`。desktop `build` 脚本改为 `bun run clean && bun build ../../packages/kernel/src/embedded-host.ts --target node --outfile dist-electron/lane-host.mjs && tsc -p tsconfig.json`。`embedded.ts` fork `lane-host.mjs`，返回 `{ url, token }`；`service.ts` 数据目录 `<userData>/lane/`。删 `apps/desktop/src/embedded-host.ts` 与 `@opencode/*`/`@effect/platform-node`/`effect` 依赖。

- [ ] **Step 4: 跑测试、构建与检查**

Run: `bun run test && npx tsc -p packages/kernel/tsconfig.json && npx tsc -p apps/desktop/tsconfig.json && bun run build:app && bun run check:embedded`
Expected: 全绿。

- [ ] **Step 5: Commit**

```bash
git add packages/kernel apps/desktop
git commit -m "feat(kernel): 内嵌宿主与旧迁移代码移除"
```

---

## 自检

- 规格覆盖：多工作区（Task 2/6/8）、模型（Task 3/6/8）、角色（Task 4/6/8）、技能（Task 4/6/8）、step（Task 7/8）、表单（Task 9）、压缩（Task 10）、文件/生成/CORS（Task 11）、内嵌/清理（Task 12）。
- 未覆盖：联网搜索（规格明确不做）、手机同步（M3b）、渲染端（M3b）。
- 已知取舍：摘要按字符估算、挂起表单不跨重启、旧历史不导入，均在规格「已知回归」中。
