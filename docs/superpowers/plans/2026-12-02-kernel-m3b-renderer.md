# Lane M3b：渲染端切 Lane + 旧运行时清理 实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 让桌面端与浏览器端只连接 Lane 内核：聊天改用 `useChat` + `LaneClient`，模型/角色/技能/权限/表单/轨迹/手机同步全部接新协议，并删除 `@opencode/*` 依赖与所有旧配置路径。

**Architecture:** `Conn` 改为 `{ baseUrl, token, directory }`；`LaneClient` 提供会话/目录/模型/角色/技能/文件/表单/生成 REST。聊天流仍由 `useChat` + `DefaultChatTransport` 消费 `/v1/chat`。`Block[]` 继续作为 UI 投影，新增从 `UIMessage` 的映射函数，`Messages`、`SessionList`、`usePhoneSync` 等组件尽量不改结构。工作区身份是 canonical directory，渲染端用 `/v1/locations/resolve` 归一化。

**Tech Stack:** React 19 · `ai@^7`（`useChat` / `DefaultChatTransport` / approval parts）· antd / antdX · zustand · TanStack Start（mobile 不改）· Socket.IO（手机同步）

**Spec:** `docs/superpowers/specs/2026-12-02-kernel-m3-parity-design.md`

## 迁移说明

Task 1–7 是一次有序的大迁移：中途可能留下还没改完的组件，导致全量 `tsc` 暂时失败。每个任务只要求自己的聚焦测试通过；Task 8 恢复全量 `tsc`、构建与依赖检查。不要在每个中间任务上强求整个 `apps/web` 编译。

## Global Constraints

- **优先用 AI SDK 现有 API**：`useChat`、`DefaultChatTransport`、`addToolApprovalResponse`、`sendAutomaticallyWhen`、`isToolUIPart`/`isDynamicToolUIPart`/`getToolName`。不要自己解析 tool part 的字符串类型或手写审批流。
- 配置只读写 `lane.json`：桌面全局 `<userData>/lane/lane.json`，项目 `<location>/.lane/lane.json`；身份文件 `.lane/lane-identity.md`。
- 技能只读 `~/.agents/skills`；`skills:save`、`installAgentDesktopSkill` 也写这里。
- 工作区 id = `realpath(directory)`；渲染端不能自己算，必须调 `/v1/locations/resolve`。
- 聊天消息只保留已加载页；不要求客户端加载完整历史，服务端负责合并。
- 中文注释与 UI 文案；Prettier；不 import `@opencode/*`。
- 手机同步协议、`apps/server`、`apps/mobile` 不改结构；只换数据源与表单来源。

## Review Focus

1. **分页不丢消息**：切换会话只加载一页，发送时服务端合并不删除旧行；重新生成必须带 `truncateAfter`。
2. **审批与表单不会卡住**：批准/拒绝/表单回答都走正确接口；待审批/待回答状态从消息 part 推导，刷新页面后仍能看到。
3. **工作区路径归一化**：软链接或带 `..` 的目录不能变成两个工作区。
4. **元数据不丢**：steps/output/error/compaction 从流式 metadata 读；不要在客户端重建消息时覆盖。
5. **旧配置彻底消失**：不读 `opencode.json`、不发 `x-opencode-directory`、不调用 `location.reload`。

---

### Task 1: LaneClient 与 Conn

**Files:**
- Modify: `apps/web/src/core/lib/laneClient.ts`
- Modify: `apps/web/src/core/lib/client.ts`
- Modify: `apps/web/src/core/lib/store.ts`
- Test: `apps/web/test/lane-client.test.ts`

**Interfaces:**
- Produces:
  - `type Conn = { baseUrl: string; token: string; directory: string }`
  - `makeClient(conn: Conn): LaneClient`
  - `LaneClient` 方法：
    - `health(): Promise<{ version: string; capabilities: string[] }>`
    - `session.list(input?: { location?: string; limit?: number; cursor?: string; archived?: boolean }): Promise<{ data: SessionInfo[]; next: string | null }>`
    - `session.create(input?: { location?: string; title?: string }): Promise<SessionInfo>`
    - `session.get(id): Promise<SessionInfo>`
    - `session.update(id, { title }): Promise<SessionInfo>`
    - `session.delete(id): Promise<{ ok: boolean }>`
    - `session.messages(id, input?: { limit?: number; cursor?: string }): Promise<{ data: LaneMessage[]; next: string | null }>`
    - `session.interrupt(id): Promise<{ ok: boolean }>`
    - `model.list(input?: { location?: string }): Promise<{ data: LaneModelInfo[] }>`
    - `agent.list(input?: { location?: string }): Promise<{ data: AgentInfo[] }>`
    - `skill.list(input?: { location?: string }): Promise<{ data: SkillInfo[] }>`
    - `file.read(input: { location?: string; path: string }): Promise<string>`
    - `file.write(input: { location?: string; path: string; content: string }): Promise<void>`
    - `location.resolve(path: string): Promise<{ location: string }>`
    - `generate.text(input: { location?: string; model?: ModelRef; agent?: string; prompt: string; system?: string }): Promise<{ text: string }>`
    - `form.reply(sessionID: string, formID: string, answer: LaneFormAnswer): Promise<void>`

- [ ] **Step 1: 写失败测试**

更新 `lane-client.test.ts`：mock server 断言以下请求：
- `session.list({ location: '/w', limit: 30, cursor: 'c', archived: false })` → `GET /v1/sessions?location=%2Fw&limit=30&cursor=c&archived=false`
- `session.messages('s1', { limit: 200 })` → `GET /v1/sessions/s1/messages?limit=200`
- `model.list({ location: '/w' })` → `GET /v1/models?location=%2Fw`
- `agent.list`、`skill.list` 同理
- `file.read({ location: '/w', path: '.lane/lane.json' })` → `GET /v1/files?location=%2Fw&path=.lane%2Flane.json`
- `file.write` → `POST /v1/files?...` body `{"content":"x"}`
- `location.resolve('/w/../w')` → `GET /v1/locations/resolve?path=%2Fw%2F..%2Fw`
- `generate.text` → `POST /v1/generate?location=%2Fw` body
- `form.reply('s1','f1',{ formID:'f1', answer:{ q0:'x' } })` → `POST /v1/sessions/s1/forms/f1/reply`
- `health()` → `GET /v1/health`

- [ ] **Step 2: 跑测试确认失败**

Run: `bun run test -- apps/web/test/lane-client.test.ts`
Expected: FAIL。

- [ ] **Step 3: 实现**

`createLaneClient` 里加 `query(params)` 辅助（忽略 `undefined`，`encodeURIComponent`）。`client.ts` 删除 `OpenCode` 与 Basic Auth，`makeClient` 直接 `createLaneClient({ baseUrl, token })`。`store.ts` 的 `Conn` 使用新类型并默认 `token: ''`。

- [ ] **Step 4: 跑聚焦测试**

Run: `bun run test -- apps/web/test/lane-client.test.ts`
Expected: PASS。全量 tsc 在 Task 8 统一收口。

- [ ] **Step 5: Commit**

```bash
git add apps/web/src/core/lib/laneClient.ts apps/web/src/core/lib/client.ts apps/web/src/core/lib/store.ts apps/web/test/lane-client.test.ts
git commit -m "feat(web): LaneClient 覆盖 M3 REST 资源"
```

---

### Task 2: laneConfig 与桌面配置 IPC

**Files:**
- Rename: `apps/web/src/core/lib/opencodeConfig.ts` → `apps/web/src/core/lib/laneConfig.ts`
- Modify: `apps/web/src/core/lib/bridge.ts`
- Modify: `apps/desktop/src/preload.cts`
- Modify: `apps/desktop/src/ipc/config.ts`
- Modify: `apps/desktop/src/ipc/index.ts`（如 handler 名变）
- Modify: `apps/desktop/src/ipc/skills.ts`（根改 `~/.agents/skills`，拒绝覆盖 `.skill-lock.json` 里登记的技能）
- Modify: `apps/desktop/src/skill.ts`（`agent-desktop` 安装目标改 `~/.agents/skills/agent-desktop`）
- Rename: `apps/web/test/opencode-config.test.ts` → `apps/web/test/lane-config.test.ts`
- Rename: `apps/web/test/seed-identity-app.test.ts` → 保持文件名，导入路径改

**Interfaces:**
- Produces:
  - `type ProviderConfig`（同旧结构）
  - `type AgentConfig`
  - `loadLaneConfig(client: LaneClient, location: string): Promise<{ path: '.lane/lane.json'; config: Record<string, unknown> }>`
  - `saveLaneConfig(client, location, config): Promise<void>`（写 `.lane/lane.json`，不 reload）
  - `loadModelConfig(client, location): Promise<Record<string, unknown>>`（桌面走 `appBridge.laneConfig.read()`）
  - `saveModelConfig(client, location, config): Promise<void>`
  - `configuredModelValues(config): string[]`
  - `saveAgentConfig(client, location, agent, previousID?): Promise<void>`
  - `seedDefaultAgents(client, location, agents): Promise<void>`
  - `deleteAgentConfig(client, location, id): Promise<void>`
  - `deleteProviderModel(client, location, providerID, modelID): Promise<void>`
  - `seedLaneIdentity(client, location): Promise<void>`
  - `LANE_IDENTITY_PATH = '.lane/lane-identity.md'`
  - `appBridge.laneConfig.{read,write,ensureIdentity}`

- [ ] **Step 1: 写失败测试**

更新 `lane-config.test.ts`：
- fake `LaneClient.file` 记录 `path`/`location`；`loadLaneConfig` 读 `.lane/lane.json`，缺失返回空对象。
- `saveLaneConfig` 写 `.lane/lane.json`，且不再调用任何 reload。
- `seedLaneIdentity` 浏览器路径写 `.lane/lane-identity.md`，再把相对路径加进 `.lane/lane.json` 的 `instructions`。
- 桌面路径用 fake `appBridge.laneConfig`：`read/write/ensureIdentity` 被调用，不碰项目文件。
- `configuredModelValues` 行为不变。

- [ ] **Step 2: 跑测试确认失败**

Run: `bun run test -- apps/web/test/lane-config.test.ts`
Expected: FAIL。

- [ ] **Step 3: 实现**

把 `read/write` 从旧 `client.file`（bytes）改成 LaneClient 的字符串接口；删除 `location.reload` 与 `x-opencode-directory`。`bridge.ts` 的 `opencodeConfig` 改名 `laneConfig`；`preload.cts` 暴露 `laneConfig` 并 invoke 同一组 `config:*` handler。`apps/desktop/src/ipc/config.ts` 的配置路径改 `<userData>/lane/lane.json`，身份文件 `<userData>/lane/lane-identity.md`。身份指令正文删掉「底层框架名」「opencode framework」的句子。`skills.ts`/`skill.ts` 的根与安装目标改 `~/.agents/skills`，保存时读该目录的 `.skill-lock.json`，命中已登记名字返回 `managed`。

- [ ] **Step 4: 跑测试与 tsc**

Run: `bun run test -- apps/web/test/lane-config.test.ts && npx tsc -p apps/web/tsconfig.json && npx tsc -p apps/desktop/tsconfig.json`
Expected: PASS。

- [ ] **Step 5: Commit**

```bash
git add apps/web/src/core/lib apps/web/test apps/desktop/src
git commit -m "refactor(web): lane.json 配置与身份指令"
```

---

### Task 3: UIMessage 投影（blocks/steps/forms）

**Files:**
- Modify: `apps/web/src/core/lib/blocks.ts`
- Modify: `apps/web/src/core/lib/trajectory.ts`
- Create: `apps/web/src/core/lib/laneBlocks.ts`
- Test: `apps/web/test/blocks-ui.test.ts`
- Test: `apps/web/test/trajectory.test.ts`（更新类型）

**Interfaces:**
- Produces:
  - `blocksFromUIMessages(messages: LaneMessage[]): Block[]`
  - `stepsFromUIMessages(messages: LaneMessage[]): Record<string, StepInfo>`
  - `formsFromUIMessages(messages: LaneMessage[]): LaneForm[]`
  - `toSessionMessageInfo(message: LaneMessage): SessionMessageInfo`（本地适配类型，`trajectory.ts` 不再 import 旧客户端）
  - `TokenUsage = { input: number; output: number; total: number }`

- [ ] **Step 1: 写失败测试**

`blocks-ui.test.ts`：
- user text + `metadata.skills` → `kind: 'user'`、`skills` 保留。
- assistant 的 `text` / `reasoning` / `tool-write`（`state: 'output-available'`）依次映射成 text/reasoning/tool block；tool status `ok`，detail 含输出路径。
- `tool-question` 的 `state: 'input-available'` 不进 Block，但出现在 `formsFromUIMessages`；回答后 `state: 'output-available'` 不再返回表单。
- compaction system 消息（`metadata.kind === 'compaction'`）不进 blocks。
- `stepsFromUIMessages` 从 `metadata.steps` 生成 `StepInfo`，tokens 映射成 `{ input, output, total }`。

`trajectory.test.ts`：把 fixture 换成 `LaneMessage`，断言 turn 时间/工具块仍能构建。

- [ ] **Step 2: 跑测试确认失败**

Run: `bun run test -- apps/web/test/blocks-ui.test.ts apps/web/test/trajectory.test.ts`
Expected: FAIL。

- [ ] **Step 3: 实现**

`blocks.ts` 删除 `@opencode/client` 类型，`StepInfo.tokens` 改用本地 `TokenUsage`。`laneBlocks.ts` 只做投影，不修改消息，并用 `ai` 的 `isToolUIPart`/`isDynamicToolUIPart`/`getToolName` 判断工具 part，不手写 `type.startsWith('tool-')`。状态映射：`input-streaming/input-available → running`、`output-available → ok`、`output-error → error`、`approval-requested → running`、`output-denied → error`。

- [ ] **Step 4: 跑测试与 tsc**

Run: `bun run test -- apps/web/test/blocks-ui.test.ts apps/web/test/trajectory.test.ts && npx tsc -p apps/web/tsconfig.json`
Expected: PASS。

- [ ] **Step 5: Commit**

```bash
git add apps/web/src/core/lib/blocks.ts apps/web/src/core/lib/trajectory.ts apps/web/src/core/lib/laneBlocks.ts apps/web/test/blocks-ui.test.ts apps/web/test/trajectory.test.ts
git commit -m "feat(web): UIMessage 到 Block/Step/Form 的投影"
```

---

### Task 4: 工作区数据

**Files:**
- Modify: `apps/web/src/core/hooks/useWorkspaces.ts`
- Modify: `apps/web/src/core/lib/store.ts`
- Modify: `apps/web/src/core/components/SessionList.tsx`
- Create: `apps/web/src/core/lib/workspaces.ts`
- Test: `apps/web/test/workspaces.test.ts`

**Interfaces:**
- Produces:
  - `type Workspace = { id: string; name: string; canonical: string }`
  - `workspaceOf(location: string, label?: string): Workspace`
  - `mergeSessionPages(current: SessionInfo[], page: SessionInfo[]): SessionInfo[]`
  - `useWorkspaces(client: LaneClient, currentLocation: string | null)` 返回
    `{ projects: Workspace[]; sessions: Record<string, WorkspaceSessions>; expanded; toggle; loadMore; refreshProjects; refreshProject; focusProject }`
  - `WorkspaceSessions = { list: SessionInfo[]; cursor: string | null; loading: boolean }`（`SessionInfo` 用 `@lane/lane-protocol`）
  - store 增加 `workspaceLabels: Record<string, string>` 与 `knownWorkspaces: string[]`

- [ ] **Step 1: 写失败测试**

`workspaces.test.ts`：
- `workspaceOf('/a/b')` → `{ id:'/a/b', name:'b', canonical:'/a/b' }`；有 label 时用 label。
- `mergeSessionPages` 按 id 去重、保留旧顺序、追加新项。
- store 默认值包含 `knownWorkspaces: []`、`workspaceLabels: {}`（直接读 `useAppStore.getState()`）。

- [ ] **Step 2: 跑测试确认失败**

Run: `bun run test -- apps/web/test/workspaces.test.ts`
Expected: FAIL。

- [ ] **Step 3: 实现**

`useWorkspaces` 不再调 `client.project`/`client.message`；`refreshProjects` 只把 `knownWorkspaces + currentLocation` 映射成 `Workspace[]`；`refreshProject(location)` 调 `client.session.list({ location, limit: 30, cursor, archived: false })`；`loadMore` 用 `next` 游标。添加工作区由 `Chat` 调 `client.location.resolve(path)` 后写入 `knownWorkspaces`。`SessionList` 的 `Project` 类型换成 `Workspace`，其余 props 不变。

- [ ] **Step 4: 跑测试与 tsc**

Run: `bun run test -- apps/web/test/workspaces.test.ts && npx tsc -p apps/web/tsconfig.json`
Expected: PASS。

- [ ] **Step 5: Commit**

```bash
git add apps/web/src/core/hooks/useWorkspaces.ts apps/web/src/core/lib/store.ts apps/web/src/core/lib/workspaces.ts apps/web/src/core/components/SessionList.tsx apps/web/test/workspaces.test.ts
git commit -m "feat(web): 本地工作区列表按 canonical location 分组"
```

---

### Task 5: useLaneChat 与 useLaneSession

**Files:**
- Modify: `apps/web/src/core/hooks/useLaneChat.ts`
- Create: `apps/web/src/core/hooks/useLaneSession.ts`
- Delete: `apps/web/src/core/hooks/useChatSession.ts`
- Test: `apps/web/test/lane-chat.test.ts`

**Interfaces:**
- Produces:
  - `createLaneChatTransport({ baseUrl, token, sessionID, getRequest? })`
  - `useLaneChat({ baseUrl, token, sessionID, getRequest? })` → `useChat` 返回值
  - `useLaneSession({ client, conn, location })` 返回：
    - `sessionID`、`workspaceID`（= location）、`messages`、`blocks`、`steps`、`forms`、`queue`、`status`、`busy`、`error`
    - `send(text, skills?)`、`selectSession(id)`、`newSession()`、`renameSession`、`deleteSession`、`stop()`、`reply(decision)`、`replyForm(answer)`、`cancelForm()`、`regenerate(userMessageID)`
    - `hasOlderMessages`、`loadingOlderMessages`、`loadOlderMessages()`（用 `session.messages` 的 `next` 游标）
    - `model`、`agentID`、`setModel`、`setAgent`

- [ ] **Step 1: 写失败测试**

`lane-chat.test.ts` 追加：
- transport 通过 `prepareSendMessagesRequest` 在 body 里带上 `sessionID/model/agent/skills/truncateAfter`（用 mock server 读 body 断言）。
- `getRequest()` 返回的字段被合并到请求体，`messages` 仍是 useChat 生成的数组。

- [ ] **Step 2: 跑测试确认失败**

Run: `bun run test -- apps/web/test/lane-chat.test.ts`
Expected: FAIL。

- [ ] **Step 3: 实现**

`useLaneSession` 内部：
- 打开 location：`session.list({ location, limit: 1, archived: false })`，有结果 `setMessages(await session.messages(id, { limit: 200 }))`，否则 `session.create({ location })`。
- 发送：`sendMessage({ text, metadata: { skills } })`；transport 的 `getRequest` 从 ref 读当前 model/agent/skills。
- 重新生成：`setMessages` 截断到目标 user 消息，`getRequest` 返回 `truncateAfter = userMessageID`，再 `sendMessage`。
- 权限：`approval-requested` part → queue；`reply` 调 `addToolApprovalResponse({ id, approved })`。
- 表单：`formsFromUIMessages` → forms；`replyForm` 调 `client.form.reply`；`cancelForm` 带 `cancel: true`。
- 停止：`chat.stop()` 后调 `session.interrupt`。
- `busy = status === 'submitted' || status === 'streaming'`。

- [ ] **Step 4: 跑测试与 tsc**

Run: `bun run test -- apps/web/test/lane-chat.test.ts && npx tsc -p apps/web/tsconfig.json`
Expected: PASS。

- [ ] **Step 5: Commit**

```bash
git add apps/web/src/core/hooks apps/web/test/lane-chat.test.ts
git commit -m "feat(web): useLaneSession 接管会话、审批与表单"
```

---

### Task 6: Chat 与选择器接线

**Files:**
- Modify: `apps/web/src/web/Chat.tsx`
- Modify: `apps/web/src/core/components/AgentPicker.tsx`
- Modify: `apps/web/src/core/components/SkillPicker.tsx`
- Modify: `apps/web/src/core/components/PermissionModal.tsx`
- Modify: `apps/web/src/core/components/QuestionPrompt.tsx`
- Modify: `apps/web/src/core/components/CustomModelModal.tsx`
- Modify: `apps/web/src/core/components/CustomAgentModal.tsx`
- Modify: `apps/web/src/core/components/SaveSkillModal.tsx`
- Modify: `apps/web/src/core/components/TrajectoryView.tsx`（props 类型）
- Modify: `apps/web/src/core/hooks/useTrajectory.ts`
- Modify: `apps/web/src/core/components/Messages.tsx`（如 Block 类型变化）

**Interfaces:**
- Consumes: Task 1 `LaneClient`、Task 3 投影、Task 4 `Workspace`、Task 5 `useLaneSession`
- Produces: Chat 不再依赖 `@opencode/client`，模型/角色/技能选择器使用 Lane GET 接口

- [ ] **Step 1: 验证点**

- `Chat.tsx` 删除 `client.model.list/default`、`switchModel`、`switchAgent`、`location.reload`、`x-opencode-directory`。
- 模型列表来自 `client.model.list({ location })`；选择只写 store 并随请求发送。
- 角色列表来自 `client.agent.list({ location })`；技能来自 `client.skill.list({ location })`。
- `AgentPicker` 的默认角色播种走 `laneConfig`；`CustomModelModal` 的 provider `package` 写 `'openai-compatible'`，文案改 `.lane/lane.json`。
- `PermissionModal` 的请求类型改为从 tool approval part 派生；`QuestionPrompt` 用 `LaneForm`。
- `TrajectoryView`/`useTrajectory` 用 `useLaneSession` 的 messages 与 metadata，不再调 `client.message.list` / `session.context`。
- `SaveSkillModal` 的 AI 重写调 `client.generate.text`，技能路径提示改 `~/.agents/skills`。
- `Chat` 的「添加工作区」改调 `client.location.resolve(path)` 后写入 `knownWorkspaces`；`renameWorkspace` 只写 `workspaceLabels`，不再调 `client.project.update`。
- `Chat` 移除 `AttachmentButton`/`useAttachments` 的挂载（附件仍禁用），其余输入区不变。

- [ ] **Step 2: 跑 tsc 找漏**

Run: `npx tsc -p apps/web/tsconfig.json`
Expected: 只剩本任务还没改完的旧类型错误。

- [ ] **Step 3: 实现**

按验证点改组件 props 与调用；`useTrajectory` 用 `client.session.messages(sessionID, { limit: 200, cursor })` 分页，`toSessionMessageInfo` 适配，context 面板用 assistant `metadata.context` 标签合成一条 system 记录。`Chat` 的 `usePhoneSync` 传 `forms[0]`，`onFormAnswer` 调 `replyForm`。

- [ ] **Step 4: 跑构建与 tsc**

Run: `npx tsc -p apps/web/tsconfig.json && bun run build`
Expected: PASS。

- [ ] **Step 5: Commit**

```bash
git add apps/web/src
git commit -m "feat(web): 聊天页接 Lane 模型/角色/技能/审批/表单/轨迹"
```

---

### Task 7: 连接页、App 与手机同步

**Files:**
- Modify: `apps/web/src/web/App.tsx`
- Modify: `apps/web/src/web/Connect.tsx`
- Modify: `apps/web/src/core/lib/bridge.ts`（`LocalService`）
- Modify: `apps/desktop/src/preload.cts` / `apps/desktop/src/ipc/localService.ts`（如类型）
- Modify: `apps/web/src/core/hooks/usePhoneSync.ts`（表单来源）
- Modify: `packages/protocol/index.d.ts`（删除 `@opencode/client` 注释）

**Interfaces:**
- `LocalService = { url: string; token: string }`
- `Connect` 字段：`baseUrl`、`token`、`directory`；校验用 `client.health()`

- [ ] **Step 1: 验证点**

- 桌面启动：`appBridge.localService()` 返回 `{url, token}`，`App` 用 token 建 Conn；没有 token 时断开。
- `Connect` 浏览器文案改「连接你自己启动的 Lane 内核」，提示从内核 stdout 复制 token；目录为空时允许（服务端用 defaultLocation）。
- `usePhoneSync(blocks, busy, forms[0], replyForm, cancelForm)`；手机发送的 `chat message` 走 `send`；手机表单回答能落到 `client.form.reply`。
- `packages/protocol` 只删注释，不改结构。

- [ ] **Step 2: 跑 tsc**

Run: `npx tsc -p apps/web/tsconfig.json && npx tsc -p apps/desktop/tsconfig.json && npx tsc --noEmit -p apps/mobile/tsconfig.json`
Expected: PASS。

- [ ] **Step 3: 实现**

按验证点改；`Connect` 的提交用 `makeClient(next).health()`，失败文案去掉 OpenCode 相关提示。`App` 的 `conn` 类型随 `Conn` 变化。

- [ ] **Step 4: 跑构建**

Run: `bun run build && bun run build:app`
Expected: PASS。

- [ ] **Step 5: Commit**

```bash
git add apps/web apps/desktop apps/mobile packages/protocol
git commit -m "feat(web): token 连接与手机同步接 Lane"
```

---

### Task 8: 清理旧运行时依赖

**Files:**
- Modify: `apps/web/package.json`
- Modify: `apps/desktop/package.json`
- Delete: `apps/web/src/core/lib/client.ts` 中残留的 OpenCode 注释（如已重写则确认）
- Modify: 所有仍 import `@opencode/client` 的文件
- Test: 全量

**Interfaces:**
- Produces: `rg "@opencode" apps/web/src apps/desktop/src packages/kernel/src` 无 import；package.json 无 `@opencode/*`

- [ ] **Step 1: 找出残留**

Run: `rg -n "@opencode|opencode\\.json|x-opencode-directory|opencodeConfig|location\\.reload" apps/web/src apps/desktop/src packages/kernel/src apps/desktop/src/preload.cts`
Expected: 只剩迁移说明/删除目标；任何运行时引用都要改。

- [ ] **Step 2: 跑全量测试确认当前状态**

Run: `bun run test`
Expected: 记录失败列表，全部与旧类型/旧导入有关。

- [ ] **Step 3: 删除与替换**

移除 `apps/web/package.json` 的 `@opencode/*`（桌面依赖已由 M3a Task 12 清理，这里只验证）；删除 `client.ts` 里旧 Basic Auth 说明与未使用的 `makeClient` 分支；把剩余 import 替换成 `@lane/lane-protocol` 或本地类型。`bun install` 更新 lock。

- [ ] **Step 4: 全量验证**

Run: `bun install && bun run test && npx tsc -p apps/web/tsconfig.json && npx tsc -p apps/desktop/tsconfig.json && npx tsc --noEmit -p apps/mobile/tsconfig.json && bun run build && bun run build:app && rg -n "@opencode" apps/web/src apps/desktop/src packages/kernel/src`
Expected: 测试/构建全绿；`rg` 无输出。

- [ ] **Step 5: Commit**

```bash
git add apps/web/package.json apps/desktop/package.json bun.lock apps/web/src apps/desktop/src
git commit -m "chore(web): 移除 @opencode 依赖与旧配置路径"
```

---

## 自检

- 规格覆盖：Conn/token（Task 1/7）、lane.json 与身份（Task 2）、Block/step/form 投影（Task 3）、工作区（Task 4）、聊天/审批/表单/轨迹（Task 5/6）、手机同步（Task 7）、依赖清理（Task 8）。
- 未覆盖：手机端 UI 不改（只验证类型）；`apps/server` 协议不改；M3a 的内核接口是本计划的前置。
- 已知取舍：工作区重命名只存本地；轨迹上下文只有标签；附件仍禁用。
