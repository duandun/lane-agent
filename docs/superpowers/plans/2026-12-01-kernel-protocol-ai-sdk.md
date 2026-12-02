# Lane 协议 AI SDK 化 + zod 化 实施计划（M1.5）

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 按用户要求，「协议都使用 AI SDK 的类型（UIMessage 等），除 UI 展示外所有类型定义都用 zod」：消息改为 AI SDK `UIMessage`、服务端用 `convertToModelMessages` 生成模型输入、Lane 自有 DTO（事件/会话/权限/错误）全部 zod 定义并在两端校验。

**Architecture:** `@lane/lane-protocol` 从纯 TS 类型升级为 zod schema 包（运行时依赖 zod，`ai` 仅 type-only）；`@lane/kernel` 存 `UIMessage[]`、用 `convertToModelMessages` 重放历史（含工具历史）、广播前 zod 校验事件；`apps/web` 的 `LaneClient` 用 zod 校验入站事件与消息。UI 展示类型（`Block`、组件 props）保持 TS 不动。

**Tech Stack:** zod · `ai@^7`（`UIMessage`、`convertToModelMessages`、`Output.object`、`ToolLoopAgent`）· express · vitest

**Spec:** `docs/superpowers/specs/2026-12-01-kernel-replacement-design.md`（「类型与校验」一节）

## Global Constraints

- `/v1` 前缀；SSE 信封为 Lane 自有（`id`/`seq`/`created`），payload 用 zod 定义。
- 消息线上/持久化一律 `UIMessage`；模型输入一律 `convertToModelMessages`。
- 工具定义、结构化输出、Lane DTO 全部 zod；UI 展示类型保持 TS。
- `@lane/lane-protocol`：运行时只依赖 zod；`ai` 只能 `import type`（浏览器 bundle 不引入 AI SDK 运行时）。
- 客户端聊天流用 AI SDK UI（`@ai-sdk/react` + `DefaultChatTransport`）；服务端 `POST /v1/chat` 返回 UI message stream。
- 注释与 UI 文案用中文；Prettier（单引号、100 列、ES5 trailing comma）。
- 不 import 任何 `@opencode/*`。

## Review Focus

1. **UIMessage 形状**：`id`/`role`/`parts` 与 AI SDK 定义一致；工具 part 用 `tool-<name>` + `toolCallId`/`state`/`input`/`output`，状态值符合 SDK。
2. **历史重放**：第二轮 prompt 时 `convertToModelMessages` 必须包含上一轮 tool-call 与 tool-result（不再丢工具历史）。
3. **zod 校验边界**：服务端广播前、客户端接收后都校验；非法事件不崩、不污染状态。
4. **结构化输出**：`Output.object` 的 `message` 增量流不得把原始 JSON 片段当 `text.delta` 发给 UI；最终对象持久化到消息 metadata。
5. **协议包边界**：`ai` 不得进入 `@lane/lane-protocol` 的运行时 import。

---

### Task 1: `@lane/lane-protocol` zod 化

**Files:**
- Create: `packages/lane-protocol/src/schemas.ts`
- Modify: `packages/lane-protocol/src/index.ts`、`package.json`（加 zod）
- Test: `packages/lane-protocol/test/schemas.test.ts`

**Interfaces:**
- Consumes: `ai` 的 `UIMessage`（type-only）
- Produces（Task 2/3 依赖）:
  - `SessionInfoSchema` / `PermissionRequestSchema` / `LaneErrorSchema`（zod）
  - `LaneEventSchema`：`id`/`seq`/`created`/`type`/`data` 的信封 + 17 种事件的 `data` schema（可先按现有 `EVENT` 键逐一定义）
  - `uiMessageSchema`：`{ id, role: 'system'|'user'|'assistant', metadata?, parts: unknown[] }`
  - `export type LaneMessage = UIMessage`
  - `parseEvent(value: unknown): LaneEvent`、`safeParseEvent(value): z.SafeParseResult`
  - `EVENT` 常量与 `encodeEvent`/`createEventDecoder` 保留

- [ ] **Step 1: 写失败测试**：合法/非法 `SessionInfo`、`PermissionRequest`、事件信封；`parseEvent` 对坏 payload 抛错、`safeParseEvent` 返回失败；合法 `uiMessageSchema` 通过、缺 `parts` 失败。
- [ ] **Step 2: 运行确认失败**（`bun run test -- packages/lane-protocol/test/schemas.test.ts`）。
- [ ] **Step 3: 实现 schemas + 导出**；`package.json` 加 `zod`；`index.ts` 重新导出；删除旧的纯 TS 重复定义（保留兼容别名如需）。
- [ ] **Step 4: 运行全量 `bun run test` 与 `npx tsc -p packages/kernel/tsconfig.json`（下游仍引用旧类型时允许临时别名）。**
- [ ] **Step 5: Commit** `feat(protocol): 事件与 DTO 改用 zod，消息类型采用 AI SDK UIMessage`

---

### Task 2: 内核 server 改存 `UIMessage` + `convertToModelMessages` + `POST /v1/chat`

**Files:**
- Modify: `packages/kernel/src/server.ts`、`packages/kernel/src/agent.ts`（如需）
- Test: `packages/kernel/test/server.test.ts`（补历史重放用例、/v1/chat 用例）

**Interfaces:**
- Consumes: Task 1 schemas；`ai` 的 `convertToModelMessages`、`toUIMessageStreamResponse`
- Produces：
  - `GET /v1/sessions/:id/messages` 返回 `UIMessage[]`；事件 payload 经 zod 校验后再广播
  - `POST /v1/chat`：body `{ messages: UIMessage[]; sessionID?: string }`，创建/复用会话，用
    `ToolLoopAgent` 跑一轮，返回 `agent.stream(...).toUIMessageStreamResponse()`（UI message
    stream，供 `useChat` 消费）；同一轮的 step/tool/turn 事件仍通过 SSE 广播（用 agent 的
    `onStepStart`/`onToolExecutionStart`/`onToolExecutionEnd`/`onFinish` 回调，避免二次消费流）
  - 权限仍走 `permission.asked` SSE + `POST /v1/permissions/:id`

- [ ] **Step 1: 写失败测试**：
  - 首轮调用 `write` 工具 → 第二轮 prompt 时（mock 模型记录收到的 `messages`）包含
    `role:'assistant'` 的 `tool-call` part 与 `role:'tool'` 的 `tool-result`；
  - `POST /v1/chat` 返回 `text/event-stream` 形状的 UI message stream（至少能读到 assistant
    text part），且响应带上 assistant 消息；`GET messages` 返回 `UIMessage[]` 符合 `uiMessageSchema`。
- [ ] **Step 2: 运行确认失败。**
- [ ] **Step 3: 实现**：用户消息 `{ id, role:'user', parts:[{type:'text',text}] }`；assistant 消息按事件折叠成 `parts`（text/reasoning/`tool-<name>`，状态与 SDK `UIToolInvocation` 一致）；`runPrompt` 用 `convertToModelMessages(session.messages.slice(0,-1))` 生成模型输入；广播前 `parseEvent` 校验；`/v1/chat` 用 `convertToModelMessages` 转 UI 消息并接 `toUIMessageStreamResponse`。
- [ ] **Step 4: 聚焦 + 全量测试、kernel tsc 通过。**
- [ ] **Step 5: Commit** `feat(kernel): 消息改用 UIMessage，新增 /v1/chat UI message stream`

---

### Task 3: 客户端改用 AI SDK UI（`useChat`）

**Files:**
- Create: `apps/web/src/core/hooks/useLaneChat.ts`
- Modify: `apps/web/src/core/lib/laneClient.ts`（保留会话/模型/权限；移除对消息流的自研消费）
- Modify: `apps/web/package.json`（加 `@ai-sdk/react`）
- Test: `apps/web/test/lane-chat.test.ts`

**Interfaces:**
- Consumes: Task 1 schemas、Task 2 `/v1/chat`、`@ai-sdk/react` 的 `useChat`、`ai` 的 `DefaultChatTransport`
- Produces：`createLaneChatTransport({ baseUrl, token, sessionID })`（返回 `DefaultChatTransport`，
  `api: `${baseUrl}/v1/chat``，`headers: { Authorization }`，`body: { sessionID }`）；
  `useLaneChat({ baseUrl, token, sessionID })` 返回 `useChat` 的 `{ messages, sendMessage, status, stop, error }`

- [ ] **Step 1: 写失败测试**：mock server 断言 transport 发出的请求 URL 为 `/v1/chat`、带
  `Authorization: Bearer`、body 含 `sessionID` 与 `messages`；`useLaneChat` 的 hook 本体是薄封装，
  在测试里只断言 transport 工厂与参数（hook 由 e2e/验证页覆盖）。
- [ ] **Step 2: 运行确认失败。**
- [ ] **Step 3: 实现** `createLaneChatTransport` + `useLaneChat`（`useChat({ transport })`，
  消息类型用 `UIMessage`）；`LaneClient` 保留 `session/model/permission` 与 SSE 订阅（权限仍走这里）。
- [ ] **Step 4: 聚焦 + 全量测试、web tsc 通过、`bun run build`。**
- [ ] **Step 5: Commit** `feat(web): 聊天流改用 AI SDK useChat 与 UI message stream`

---

### Task 4: 最终回复 `Output.object` 结构化

**Files:**
- Modify: `packages/kernel/src/agent.ts`、`server.ts`
- Test: `packages/kernel/test/agent.test.ts`、`server.test.ts`

**Interfaces:**
- Consumes: `Output.object`、`result.stream`、`result.partialOutputStream`、`createUIMessageStream`（如需要）
- Produces: 最终回复对象 `{ message, filesChanged, nextSteps? }`；assistant 消息 `metadata.output` 存该对象；**SSE 与 `/v1/chat` 的 UI message stream 都只暴露 `message` 文本，不得出现原始 JSON**

- [ ] **Step 1: 写失败测试**：mock 输出符合 schema 的 JSON；断言 SSE `text.delta` 不含 `{"message"`、拼起来等于 `message`；`/v1/chat` 的 UI stream 里 assistant text part 等于 `message`（不是 JSON）；消息 `metadata.output.message === message`；工具事件不变。
- [ ] **Step 2: 运行确认失败。**
- [ ] **Step 3: 实现**：agent `output: Output.object({ schema: AgentOutput })`；`result.stream` 取工具/步骤事件（忽略 JSON 文本 part），`result.partialOutputStream` 取 `message` 增量发 SSE `text.*`；`/v1/chat` 的 UI stream 需按 AI SDK 文档（先读 `node_modules/ai/docs` 与 `src/`）用 `createUIMessageStream`/`toUIMessageStream` 组装：工具 part 来自 stream，文本 part 用 partialOutputStream 的 `message` 增量，禁止把 JSON 文本写进 UI stream。
- [ ] **Step 4: 聚焦 + 全量测试、kernel/web tsc、`bun run build`。**
- [ ] **Step 5: Commit** `feat(kernel): 最终回复使用 zod 结构化输出`

---

## 后续（M2+）

- UI 的 `blocks.ts` 改为从 `UIMessage.parts` 投影（UI 展示层，M3 接入时做）
- SQLite 持久化直接存 `UIMessage`（M2）

---

### Task 5: 移除 `/prompt` + SSE，权限改用 AI SDK `toolApproval`

**背景**：用户要求「不需要 /prompt + SSE 自研了，都使用 AI SDK UI message stream」。

**Files:**
- Modify: `packages/kernel/src/{agent,tools,server}.ts`
- Modify: `packages/lane-protocol/src/{schemas,events,sse,index}.ts`（删除不再使用的 Lane 事件协议）
- Modify: `apps/web/src/core/lib/laneClient.ts`（移除 event.subscribe / prompt / permission.reply）
- Test: `packages/kernel/test/{agent,server,e2e}.test.ts`、`apps/web/test/lane-client.test.ts`

**职责边界（用户要求）**：`server.ts` 只保留 HTTP/Express 层（鉴权、路由、会话/消息存储、错误响应封装）；**所有 AI agent 相关逻辑移到 `agent.ts`**：SYSTEM 指令、模型/工具装配（含 `toolApproval`）、agent 构建、`runTurn`/UI stream 组装、assistant parts 折叠、`metadata.output`、agent 错误分类（`UPSTREAM_FAILURE`/`INTERNAL_FAILURE` 等）。`server.ts` 调 `agent.ts` 暴露的入口，不直接 `import { ToolLoopAgent`。

另外修掉 Task 4 复审的 Minor 1：`/v1/chat` 的 UI stream 文本目前是「finish 时一次性 text-delta」，Task 5 要改为从 `partialOutputStream.message` 增量写 `text-start`/`text-delta`/`text-end`（在 `finish` 之前），与 SSE 路径一致；测试断言 mock 多段输出时 UI 文本按增量到达。

**Interfaces:**
- Agent: `toolApproval: { write: 'user-approval', bash: 'user-approval' }`（read/grep/glob 默认执行）；去掉 `onPermission` 桥与 `requiresPermission` 标注（或保留为 toolApproval 映射的来源）。
- Server：删除 `POST /v1/sessions/:id/prompt`、`GET /v1/events`、`broadcast`/事件日志、`runTurn` 的 Lane 事件发射、`POST /v1/permissions/:id`；`/v1/chat` 成为唯一运行入口。
- Protocol：删除 `LaneEvent`/`EVENT` 相关 schema 与 `encodeEvent`/`createEventDecoder`（保留 session/error DTO 与 `uiMessageSchema`）。
- 客户端：`LaneClient` 只保留 session/model/messages；`useLaneChat` 的 `useChat` 配置加 `sendAutomaticallyWhen: lastAssistantMessageIsCompleteWithApprovalResponses`。

- [ ] **Step 1: 写失败测试**：
  - `/v1/chat` 一轮中 `write` 工具停在 `approval-requested`（UI stream 里 tool part 的 state），文件未写；
  - 客户端把该 assistant 消息（含 approval 响应）再次 POST 到 `/v1/chat` → 工具执行、文件写入、流结束；
  - 拒绝响应 → 工具不执行、返回 denied 输出；
  - 旧 `/prompt`、`/events`、`/permissions` 返回 404。
- [ ] **Step 2: 运行确认失败。**
- [ ] **Step 3: 实现**：agent `toolApproval`；server 删除旧路由/SSE/权限桥；协议包删除事件 API；客户端移除对应方法并加 `sendAutomaticallyWhen`。
- [ ] **Step 4: 全量测试、kernel/web tsc、`bun run build`、确认无残留引用（grep `/events`、`EVENT.`、`encodeEvent`）。**
- [ ] **Step 5: Commit** `refactor(kernel): 移除 /prompt 与自研 SSE，权限改用 AI SDK toolApproval`
