# Lane 内核替换设计（桌面本地模式）

## 意图与背景

目标是**摆脱 opencode 运行时依赖**：不再内嵌 `@opencode/server`，也不让渲染端依赖
`@opencode/client`。用 AI SDK 重写 agent 内核，并定义 Lane 自己的客户端协议。

最终形态是一个可独立运行的 **Lane Server**：桌面端在 utilityProcess 里内嵌它，
浏览器版将来连接托管服务（方案 A：云端执行）或本地服务。协议从一开始就按「有
workspace / 账号概念」设计，但**本阶段只实现桌面单用户本地模式**。

云平台（账号、沙箱、计费、密钥托管、多租户）是后续独立项目，不在本设计范围内。

## 目标 / 非目标 / 反目标

**目标**
- 删除 `@opencode/server`、`@opencode/client` 等运行时依赖
- 一套 Lane 协议同时服务本地（桌面）与将来的远程（托管）模式
- 保留现有产品能力（见「里程碑」的 M1–M3），不回归

**非目标（本阶段不做）**
- 云端执行、账号体系、计费、多租户沙箱、模型 Key 托管
- MCP / LSP / 子代理 / 后台任务 / worktree 管理 / 高级压缩
- 手机端 / 中继服务改动（它们只消费渲染端同步出的事件）

**反目标**
- 不兼容 opencode 的 HTTP/事件契约（不去「伪装」opencode 协议）
- 不做「可回退切换」的双内核开关——旧路径只保留到迁移完，随后删除
- 不追求与 opencode 事件名/消息形状一一对应

## 架构

```
渲染进程 (React, apps/web)
   │  LaneClient（自研，替代 @opencode/client）
   │  HTTP + SSE，token 鉴权
   ▼
Lane Server  ── 桌面端：utilityProcess 内嵌（apps/desktop）
   │           浏览器端(将来)：托管控制面
   ├─ agent loop（AI SDK streamText / generateText + 工具循环）
   ├─ 工具：read / write / edit / bash / grep / glob
   ├─ 权限审批
   ├─ 会话 / 消息 / step 存储（自有 SQLite schema）
   └─ 模型目录与供应商（AI SDK providers + 自有元数据）
```

### 关键决策

| 主题 | 决定 | 备注 |
|---|---|---|
| 客户端 | 定义 `LaneClient` 接口，渲染端只依赖它 | expand 阶段内部先用 opencode 实现，contract 后删 |
| 协议 | 自有 REST + SSE，`/v1` 前缀 | 见下「协议」 |
| 协议类型 | **数据模型全盘使用 AI SDK 类型 + zod**：消息用 `UIMessage`（`ai`），模型输入用 `convertToModelMessages`，工具 I/O、结构化输出、Lane 自有 DTO（事件/会话/权限/错误）用 zod schema 定义并运行时校验 | 仅 UI 展示类型（`Block`、组件 props）保留 TS；`@lane/lane-protocol` 依赖 zod，并 type-only 引用 `ai` |
| 鉴权（本地） | Bearer token + 过期，渲染端内存持有 | 云模式复用同一机制 |
| 配置 | 沿用 `opencode.json` 的 `providers` 结构 | 迁移成本最低；未来可改 `lane.json` |
| 存储 | 自有 SQLite schema + 一次性迁移旧 `opencode.db` | 旧会话导入，否则历史丢失 |
| 事件 | 自有 SSE 信封（AI SDK 没有服务端推送信封），payload 用 zod 定义 | 版本协商见下 |

## 协议（v1，本地模式子集）

### REST 资源

```
POST /v1/auth            → { token }
GET  /v1/sessions        → 分页会话列表（含 workspace 归属）
POST /v1/sessions        → 创建会话
GET  /v1/sessions/{id}   → 会话详情
POST /v1/sessions/{id}/prompt   → 发一轮 prompt
POST /v1/sessions/{id}/interrupt → 中断
PATCH/POST /v1/sessions/{id}     → 重命名 / 归档等
GET  /v1/sessions/{id}/messages  → 分页消息（cursor）
GET  /v1/models          → 模型目录
GET  /v1/agents          → 角色列表
GET  /v1/skills          → 技能列表
GET  /v1/files/{path}    → 读工作区文件
POST /v1/files/{path}    → 写工作区文件
POST /v1/permissions/{id} → 审批回复（allow/deny/always）
GET  /v1/events          → SSE 订阅
```

工作区作为资源先以 `location.directory` 表达（本地模式只有一个工作区），
`/v1/workspaces` 预留给云模式。

### 类型与校验（zod + AI SDK）

- **消息**：线上与持久化都用 AI SDK 的 `UIMessage`（`id`/`role`/`parts`/`metadata`），服务端用
  `convertToModelMessages` 转成 `ModelMessage` 喂给 `ToolLoopAgent`（工具历史因此能跨轮次重放）。
- **客户端**：聊天流用 AI SDK UI（`@ai-sdk/react` 的 `useChat` + `DefaultChatTransport`），
  服务端对应 `POST /v1/chat` 返回 UI message stream（`toUIMessageStreamResponse` /
  `createUIMessageStreamResponse`）。**不再保留 `/prompt` + 自研 SSE 事件流**；
  权限审批改用 AI SDK 原生 `toolApproval`（`write`/`bash` 为 `user-approval`，审批状态与
  回复都走 UI message stream，`addToolApprovalResponse` + `sendAutomaticallyWhen`）。
  会话/模型/消息查询等非流式能力仍走 Lane REST。
- **AI SDK 原生**：工具定义（`tool` + zod `inputSchema`）、结构化输出（`Output.object`）、
  工具历史/步骤结果都直接用 SDK 类型。
- **Lane 自有 DTO**：SSE 事件信封与各事件 payload、`SessionInfo`、`PermissionRequest`、
  错误体，全部用 zod schema 定义并导出推断类型；服务端广播前、客户端接收后都做校验。
- **例外**：UI 展示类型（`Block`、组件 props）保留普通 TS，不进入协议包。
- `@lane/lane-protocol` 的零依赖约束**取消**：运行时依赖 zod，`ai` 仅 type-only 引用。

### SSE 事件（v1 最小集，够驱动现有 UI）

- 对话：`turn.started`、`text.started/delta/ended`、`reasoning.*`、`step.*`
- 工具：`tool.started/called/succeeded/failed`
- 控制：`permission.asked/replied`、`turn.succeeded/failed/interrupted`
- 系统：`server.connected`、`heartbeat`

事件带 `id` + `seq`，支持 `Last-Event-ID` 断线续传。

### 错误模型

统一 `{ code, message, retryable }`，`code` 分类：`auth` / `quota` / `workspace` /
`upstream` / `invalid-request` / `not-found` / `internal`。云模式再扩展 `quota`。

### 版本协商

`GET /v1/health` 返回 `{ version, capabilities: string[] }`，客户端按能力降级。

## 消息 / 存储形状

新消息 DTO 对齐现有 `blocksFromMessages` 需要的字段（user / assistant 的 text、
reasoning、tool 三部分 + time + tokens + cost），但字段名由 Lane 定义。轨迹视图
依赖的 step 汇总（耗时、token、cost）继续保留。

SQLite schema（初版）：
- `session(id, workspace_dir, title, model, agent, created, updated, archived)`
- `message(id, session_id, seq, type, time_created, data_json)`
- `step(id, message_id, tokens, cost, started, ended, finish, error)`

迁移：读取旧 `opencode.db` 的 `session_v2` / `session_message`，映射到新 schema，
**M2 一次性导入**，不做双读过渡期；导入后旧 `opencode.db` 保留为备份文件。

## 里程碑

- **M1 单会话闭环**：`LaneClient` + 自有事件 + AI SDK 内核（文本 + read/write/
  bash/grep/glob + 权限审批 + abort）。桌面可跑通一轮完整对话。
- **M2 持久化与历史**：SQLite 新 schema、会话列表/分页、消息重建、旧库迁移、
  会话重命名/删除。
- **M3 对齐现有能力**：模型/角色选择、技能加载、轨迹 step 汇总、压缩（先做最简）、
  手机同步、**联网搜索**。
- **M4 移除 opencode**：`LaneClient` 只剩 Lane 实现，删除 `@opencode/*` 依赖与
  embedded host；`opencode.json` 的 providers 改由自研元数据读取。

### 后续 / 云平台阶段（M4 之后，本设计不展开）

- **code mode（代码编排工具 + 沙箱执行，参考 Cloudflare Agents SDK）**：agent 拿到一个
  `execute(代码)` 工具，用代码（TypeScript 等）编排多个工具调用（循环/条件/批处理），代码在
  隔离沙箱里执行、结果序列化返回，替代逐个 tool-call。对「批量、可预描述、无依赖」的操作有
  token/延迟/可靠性收益，但对探索式工作流（grep→read→edit，依赖前置结果）提升有限。本地模式
  不做（read/write/bash + 权限审批已覆盖主风险）；云平台阶段随沙箱（microVM/isolate）一起评估，
  不进 M1–M4 的执行范围。
- 其余云平台能力：账号体系、工作区供给、计费、模型 Key 托管、多租户沙箱（详见「意图」
  与「非目标」）。

### 联网搜索（M3）

- 实现为 `web_search` 工具（需权限审批），优先接搜索 API（Tavily / Serper 等，用户
  配置 Key），不可用时回退 provider 内置搜索；不做裸网页抓取（脏、易超时）。
- 配置写进模型/供应商配置的 `settings`（如 `search.apiKey`），沿用量控制走权限审批。
- 结果是结构化的「标题 + 摘要 + 链接」，随工具结果回给模型，不直接进持久化消息。
- 浏览器/云模式复用同一工具；Key 由服务端托管（云模式）或本地配置（桌面模式）。

## 已定决策

- **模型元数据：静态内置表 + 保守默认兜底。** 内核内置一份常见供应商的模型清单
  （OpenAI / DeepSeek / Qwen / GLM / Kimi / 本地 OpenAI 兼容等）。用户自定义模型不写全
  `capabilities` / `limit` / `cost` 时，套保守默认（仅 text 输入、200k context、成本 0）。
  桌面端要求离线可用，不依赖 models.dev；后续可把 models.dev 作为「在线增强」追加，
  不作为第一版依赖。UI 里的「图片输入」开关继续控制 `capabilities.input`。
- **鉴权：Bearer token + 过期。** 本地模式下由服务端每次启动随机生成，渲染端内存持有、
  过期续期；云模式复用同一机制，只是令牌由控制面签发。
- **旧会话迁移：M2 一次性导入。** 不做「旧库只读 + 新会话写新库」的过渡期；导入后旧
  `opencode.db` 保留为备份文件。
