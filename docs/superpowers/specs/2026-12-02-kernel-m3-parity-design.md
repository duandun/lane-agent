# Lane 内核 M3：对齐现有能力设计

## 意图

M1 跑通了单会话闭环，M2 把会话/消息落进 SQLite。M3 要让内核成为唯一运行时：
渲染端只依赖 `LaneClient` 与 Lane 协议，模型 / 角色 / 技能 / 轨迹 step /
压缩在界面上继续可用，跨工作区行为不回归。M3 **吸收原 M4 的依赖清理**：配置、
数据目录、包依赖全部 Lane 原生，不再读写旧运行时的文件或包。旧会话历史不导入，
`lane.db` 从空库开始。

最终交付两段，可分别验收：

- **M3a 内核侧**：多工作区、模型目录与按请求选模型、角色、技能、`question`
  表单、step 汇总、压缩、文本生成、文件读写、CORS、
  Electron utilityProcess 内嵌。
- **M3b 渲染端**：`Chat` 改接 `useChat` + `LaneClient`，模型/角色/技能选择器、
  权限弹窗、轨迹视图、工作区列表、手机同步全部切到新协议，并删除
  `@opencode/*` 依赖。

## 已定决策

- **唯一运行时**：M3 结束时桌面端只连 Lane 内核；浏览器版连接手动启动的 Lane
  内核。`@opencode/*` 包、旧配置/数据文件、旧 embedded host、旧库迁移代码全部删除。
- **不导入旧历史**：`lane.db` 从空库开始，不读旧会话库。
- **多工作区按目录身份**：工作区 id = `realpath(directory)`。不做 git 根归并，
  同一仓库的不同子目录算不同工作区。会话的 `location` 就是工具根与配置作用域。
- **Lane 原生配置**：全局 `~/.config/lane/lane.json`（Electron 用
  `<userData>/lane/lane.json`），项目 `<location>/.lane/lane.json`；读写
  `providers` / `agents` / `instructions` / `model` / `default_agent`。不读旧
  `opencode.json`，用户需重新填供应商与角色。
- **模型来源**：以 `lane.json` 已配置的 OpenAI 兼容供应商为准；静态内置表只
  补元数据，不凭空提供没有供应商配置的模型。
- **技能注入**：用户选中的 `SKILL.md` 正文注入本轮 instructions，不做模型可调的
  技能工具。
- **优先用 AI SDK 现成能力**：消息校验 `safeValidateUIMessages`、转换
  `convertToModelMessages`、裁剪 `pruneMessages`/`prepareStep`、step
  `onStepStart/onStepFinish`、流式元数据 `messageMetadata`、模型
  `createProviderRegistry` + `createOpenAICompatible`、客户端
  `useChat`/`DefaultChatTransport`/`toolApproval`。只有 SDK 没有的能力才自己实现。
- **step 存储**：step 汇总写进 assistant 消息的 `metadata`，不新增 step 表。
- **压缩先做最简**：自动阈值触发 + 上游超长错误重试一次；摘要存成 `system` 消息，
  不做手动 `/compact`、不做后台预计算。
- **不做**：联网搜索、MCP/LSP/子代理、附件、Windows 验收。

## 架构

```
渲染进程
  LaneClient（REST）+ useChat（UI message stream）
        │  Bearer token
        ▼
Lane Server（Electron utilityProcess 或 node 手动启动）
  ├─ 配置：global lane.json + <location>/.lane/lane.json
  ├─ 模型目录：供应商 → LanguageModel（按请求）
  ├─ 角色/技能：按 location 读取，注入本轮 instructions
  ├─ agent loop：ToolLoopAgent + 工具（含 question）+ toolApproval
  ├─ 存储：共享 SQLite，会话带 location；assistant metadata 带 steps
  └─ /v1/files、/v1/generate、CORS
```

一个 server 进程服务所有工作区；每个请求按 `location` 解析工作区，工具根、角色、
技能、模型目录都以该 location 为准。按 location 读配置 + 建 `LanguageModel`，
不做常驻实例缓存。

## 协议变化（v1 增量）

现有：`/v1/health`、`/v1/models`、`/v1/sessions`、`/v1/sessions/:id`、
`/v1/sessions/:id/messages`、`/v1/chat`、`/v1/sessions/:id/interrupt`。

新增/调整：

```
GET  /v1/models?location=            → { data: LaneModelInfo[] }
GET  /v1/agents?location=            → { data: AgentInfo[] }
GET  /v1/skills?location=            → { data: SkillInfo[] }
GET  /v1/files?location=&path=       → { content: string }
POST /v1/files?location=&path=       → { content: string } → { ok: true }
GET  /v1/locations/resolve?path=     → { location: string }（realpath 后的目录）
POST /v1/generate?location=          → { model?, agent?, prompt, system? } → { text }
GET  /v1/sessions?location=          → 只返回该工作区的会话
POST /v1/sessions                    → { location?, title? }
POST /v1/sessions/:id/forms/:formID/reply → { answer?: Record<string, LaneFormValue>; cancel?: boolean }
POST /v1/chat                        → body 增加 model? / agent? / skills? / truncateAfter?
```

`location` 参数缺省时用 server 的 `defaultLocation`（手动启动时 `process.cwd()`，
Electron 传给宿主的工作目录）。所有 location 都先 `realpath`；相对路径或不存在
一律 400 `workspace`。

### 类型（`@lane/lane-protocol`）

新增 zod schema 与推断类型：

```ts
export type LaneModelInfo = {
  id: string;
  name: string;
  provider: string;               // 供应商配置键
  capabilities: { input: Array<'text' | 'image'> };
  limit: { context: number; output: number };
  cost: { input: number; output: number };
};

export type AgentInfo = {
  id: string;
  name: string;
  description?: string;
  model?: { providerID: string; id: string };
};

export type SkillInfo = {
  id: string;
  name: string;
  description: string;
};

export type LaneFormValue = string | number | boolean | string[];

export type LaneFormField = {
  key: string;                       // q0, q1…
  title?: string;                    // question.header
  description?: string;              // question.question
  required?: boolean;
  hidden?: boolean;
  when?: Array<{ key: string; op: 'eq' | 'neq'; value: string | number | boolean }>;
  type: 'string' | 'multiselect';
  options?: Array<{ value: string; label: string; description?: string }>;
  custom?: boolean;
  default?: string | string[];
};

export type LaneForm = {
  id: string;                        // 工具调用的 toolCallId
  sessionID: string;
  title: string;
  fields: LaneFormField[];
};

export type LaneFormAnswer = {
  formID: string;
  answer?: Record<string, LaneFormValue>;
  cancel?: boolean;
};

export type LaneStep = {
  index: number;
  started: number;
  ended?: number;
  firstToken?: number;
  finish?: string;
  tokens: { input: number; output: number; total: number };
  cost: number;
  error?: boolean;
};

export type LaneMessageMetadata = {
  created: number;                // 服务端落库时间；listMessages 对旧行用 DB created 补齐
  model?: { providerID: string; id: string };
  agent?: string;
  steps?: LaneStep[];
  context?: string[];             // 本轮注入项标签：system / identity / agent:x / skill:y
  skills?: Array<{ id: string; name: string }>; // 挂在 user 消息上
  compaction?: {                  // system 消息上是本次压缩；assistant 上是「本轮发生过压缩」
    reason: 'auto' | 'overflow';
    before: number;               // 压缩前估算 tokens
    after: number;                // 压缩后估算 tokens
  };
  output?: unknown;               // AgentOutput
  error?: LaneErrorBody;
};
```

`uiMessageSchema` 不变（metadata 仍是 `record<string, unknown>`）；元数据由 kernel
写入、渲染端按上述 TS 类型读取。

## 配置

### 来源与合并

- **global**：`LaneServerOptions.configPath`。Electron 传
  `<userData>/lane/lane.json`；手动启动默认 `~/.config/lane/lane.json`，可用
  `LANE_CONFIG` 覆盖。
- **project**：`<location>/.lane/lane.json`。文件不存在视为空。
- 合并顺序 global → project（project 覆盖）：
  - `providers`：按供应商键合并，`models` 再按模型键合并。
  - `agents`：按 role id 合并。
  - `instructions`：global 在前、project 在后，去重。
  - `model` / `default_agent`：project 有值则覆盖。
- 单个配置文件 JSON 解析失败只记日志并忽略该层，不阻断启动。
- `instructions` 里的相对路径按「声明它的配置文件所在目录」解析；绝对路径原样。
  读取失败的指令文件跳过并记日志。

### 模型目录

- 只接受 `package`/`npm` 含 `openai-compatible` 的供应商；没有 `package` 时也按
  OpenAI 兼容处理。其他供应商跳过并记一次日志。
- `baseURL` 取 `settings.baseURL` 或 `options.baseURL`；`apiKey` 取
  `settings.apiKey` / `options.apiKey` / 第一个 `env` 声明的环境变量。缺任一项跳过。
- 模型元数据优先级：模型配置里的 `name` / `capabilities` / `limit` / `cost` →
  静态表按模型 id 匹配 → 保守默认（text only、200k 上下文、output 50k、cost 0）。
- `/v1/chat` 的 `model` 为 `{ providerID, id }`；不传时按 `agent.model` →
  config `model` → 目录第一项。目录为空或供应商不可用时，`/v1/chat` 返回 500
  `internal`（服务端配置问题），`/v1/models` 返回空列表。
- 模型配置里的 `modelID` 是真正传给上游的 id；目录键（`providerID/id`）仍是配置键。
  没写 `modelID` 时两者相同。
- 每次请求重新读配置，用户改完 `lane.json` 立即生效，不需要 reload。
- 模型实例用 `createOpenAICompatible({ name: providerID, baseURL, apiKey })
  .chatModel(modelID)`。模型级 `settings`（如 `supportsDeveloperRole`）M3 忽略。

### 角色

- 读合并后配置的 `agents` 映射；过滤 `mode === 'subagent'` 与 `hidden === true`。
- `name` = 配置里的 `name` ?? role id。
- `model` 支持 `"provider/model"` 字符串或 `{ providerID, model }` 对象，统一成
  `{ providerID, id }`。
- `/v1/chat` 的 `agent` 必须是可用 role id，未知或子代理返回 400。
- 运行时 instructions 顺序：`SYSTEM` → config `instructions` 内容 → `agent.system` →
  选中技能正文。角色不传时用 config `default_agent`（若可用），否则只有前两层。

### 技能

- 唯一目录：`~/.agents/skills/*/SKILL.md`。不读项目级技能目录，也不读 app 数据目录。
- 写入方同步改到 `~/.agents/skills`：`apps/desktop/src/ipc/skills.ts` 的
  `skills:save` 与 `apps/desktop/src/skill.ts` 的 `installAgentDesktopSkill`。
  该目录由 skills CLI 管理，存在 `.skill-lock.json`；保存时除现有的
  `agent-desktop` 保护外，再拒绝覆盖 lock 文件里登记的技能。
- 只扫一层子目录；id = frontmatter `name` ?? 目录名，必须匹配
  `^[a-z0-9][a-z0-9-]{0,63}$`。
- frontmatter 只解析 `name` / `description`，支持单行、引号和 `>` / `|` 块标量；
  不引入 YAML 依赖。缺少 description 的技能仍列出（描述为空）。
- `/v1/chat` 的 `skills` 是 id 数组，最多 8 个；任一 id 不存在返回 400。正文去掉
  frontmatter 后按 `## 技能：<name>` 分段注入 instructions。单文件上限 256KB、
  合计上限 512KB，超限 400。

## 历史写入与运行输入

聊天窗口是分页的（最多 200 条一页），客户端发送时只带已加载的部分；不能因此删掉
没加载的旧消息。

- `/v1/chat` 不再整段替换。收到 body 后先按 id `mergeMessages(clientHistory)`：
  已存在的消息更新内容与 metadata，新消息按当前最大 seq 追加，未出现在 body 里的
  旧行保持不动。
- 重新生成才截断：body 的 `truncateAfter` 是消息 id，服务端删除该消息之后的所有行
  （seq 更大），再按上面的规则合并。
- 合并后从 DB 读取**完整历史**（不受客户端分页影响）作为本轮模型输入；客户端
  没加载的旧消息因此仍进入上下文。
- 本轮结束把 `run.messages`（完整历史 + 新 assistant）再按 id 合并落库；审批续轮
  因此更新同一条 assistant，而不是新增。
- 压缩是唯一会删除旧行的路径：它基于 DB 完整历史生成摘要，然后
  `replaceMessages([摘要, ...最近 6 条])`。
- metadata 合并规则：服务端字段（`created`、`steps`、`context`、`compaction`、
  `output`、`error`）以服务端为准；客户端带来的其他字段保留。
- 自动标题取 DB 里第一条 user 消息，而不是客户端 body 的第一条（body 可能只是
  分页窗口）。

## step 与轨迹

- `runChat` 用 `agent.stream({ onStepStart, onStepFinish })` 收集每一步：
  `started`、`ended`、`finishReason`、usage（input/output/total）。
- 第一个 text/reasoning delta 到达时给当前 step 记 `firstToken`。
- `cost = input/1e6 * cost.input + output/1e6 * cost.output`，成本来自模型目录。
- 元数据必须真的流回客户端：`toUIMessageStream` 传入 `messageMetadata`，
  `part.type === 'start'` 时给 `{ created, model, agent, context }`，
  `part.type === 'finish'` 时给 `{ steps, output?, error?, compaction? }`。
  只在 `onEnd` 里改 `responseMessage.metadata` 客户端看不到，下一轮还会把无
  metadata 的消息写回库里。
- `onEnd` 持久化时写同一份 metadata；每条消息都带 `created`。`listMessages` 对
  没有 `created` 的行用 DB 列的 `created` 补齐。
- 轨迹重开页面后从 `metadata.steps` 重建；`firstToken` 缺失时渲染端按 undefined
  处理。上下文面板只显示标签，不再存指令全文（避免每条 assistant 重复大段技能正文）。
- 只有消息级时间（`created`）与 step 时间；没有逐 part 时间，轨迹里文本/工具块的
  细粒度时序会退化到用消息时间与 step 时间近似。

## 表单提问

模型通过内核的 `question` 工具向用户提结构化问题；表单是工具调用的中间状态，不单独
落表。

- **接线**：`runChat` 增加 `sessionID` 与 `askForm(form, signal)`；server 持有
  `Map<formID, pending>`，工具 `execute` 只通过 `askForm` 拿 Promise。
- **工具**：`question`，不需要审批。入参
  `{ questions: Array<{ question: string; header?: string; options?: Array<{ label: string;
  description?: string }>; multiple?: boolean }> }`；最多 5 个问题、每题最多 20 个选项。
  语言与现有 UI 一致，用中文。
- **表单映射**：第 i 个问题映射成 `q{i}` 字段，`title = header`、`description =
  question`；`multiple: true` → `multiselect`，否则 `string`；`custom: true`，允许
  输入自定义答案。`form.id = toolCallId`，`title = '问题'`。
- **挂起与回复**：`execute` 把表单登记进 server 的内存注册表并等待 Promise；客户端
  用 `POST /v1/sessions/:id/forms/:formID/reply` 回答或取消。服务端校验会话归属、
  表单存在且未结算（未知 404、已结算 409）、答案形状合法，然后解析 Promise。
- **返回给模型**：工具输出 `{ answers: string[][] }`；取消时输出
  `{ answers: [], canceled: true }`，content 说明用户取消了提问，不抛错避免重试。
- **中断清理**：abort、删会话、客户端断开时，把该会话所有挂起表单解析为取消并清掉
  注册表；服务重启后挂起表单丢失，客户端再回复得到 404（与审批请求同一限制）。
- **渲染端**：`blocksFromUIMessages` 把 `tool-question` 的 `input-available` 状态
  映射成待回答表单；`QuestionPrompt` 继续复用，只把类型从旧客户端换成
  `LaneForm`。回答成功后 tool part 随流更新为 `output-available`，队列自动清空。
- **手机同步**：同一个表单通过 `agent form` 事件发给手机，手机提交后桌面端转调
  上面的回复接口；桌面和手机都能回答。

## 压缩（最简）

触发两种：

- **自动阈值**：每轮 `/v1/chat` 合并完客户端消息、从 DB 读出完整历史后，
  加上 instructions 估算 tokens；超过
  `limit.context - max(16k, limit.context * 15%)` 就压缩。
- **上游超长**：首轮 `runChat` 因上下文超长失败（`APICallError` 且文案匹配
  `context` / `too long` / `maximum`）时，压缩后重试一次；再失败按原有上游错误返回。

SDK 现成能力：AI SDK 7 没有自动摘要式压缩。可用的只有：

- `pruneMessages()`：机械裁剪 `ModelMessage`（reasoning、tool call/result、空消息），
  不做摘要（`ai/docs/07-reference/02-ai-sdk-ui/32-prune-messages.mdx`）。
- `prepareStep`：agent 循环内的消息改写挂点，文档示例就是用它做压缩
  （`ai/docs/03-agents/04-loop-control.mdx`「Context Management」）。
- provider 原生压缩（如 `openai.compaction` 自定义内容）只对支持的供应商生效；
  我们走 OpenAI 兼容供应商，用不上。

因此分两层：

1. **发送前机械裁剪**：`convertToModelMessages` 后先
   `pruneMessages({ reasoning: 'all', toolCalls: 'before-last-3-messages',
   emptyMessages: 'remove' })`，用裁剪后的结果估算；仍超阈值才走摘要。
   裁剪只影响本次模型输入，不改库。
2. **循环内裁剪**：`prepareStep` 按同一规则对 `messages` 裁剪，防止单轮工具结果
   把上下文撑爆；同样只改模型输入。

估算方式：裁剪后消息的文本/JSON 字符数之和 `ceil(chars / 2)`，加上 instructions
字符数；偏保守，宁可早压缩。

压缩过程：

1. 基于 DB 里的完整历史（不是客户端发来的分页子集）：保留最近 6 条（含本轮
   user）逐字不动，更早的消息送去摘要。
2. 摘要用 `generateText`（同模型、无工具、共享 abort），提示词要求输出中文摘要，
   保留用户目标、已做决定、改过的文件、未完成事项、关键错误与结论，不编造，
   不超过 2000 字。单个工具输出先截到 4k 字符再进摘要。
3. 结果写成一条 `role: 'system'`、`metadata.kind = 'compaction'` 的消息，
   `parts` 只有摘要文本，`metadata.compaction` 记 `reason/before/after`；
   历史变成 `[压缩消息, ...最近 6 条]`。
4. 摘要调用失败时退化为机械截断：保留最近 6 条，前面加一条
   `[更早的 N 条消息已省略]` 的 system 消息，不阻断本轮。
5. 压缩后的历史用 `replaceMessages` 落库（这是唯一删除旧行的路径）；本轮
   assistant 照常追加。assistant `metadata.compaction` 标记「本轮发生过压缩」，
   供渲染端同步。

运行时处理：`runChat` 把 `metadata.kind = 'compaction'` 的 system 消息从
`convertToModelMessages` 的输入里剔除，摘要文本拼进 instructions
（`## 之前的对话摘要`）。这样不依赖 AI SDK 对 system 消息的支持，也不会把摘要
当成一轮对话。

渲染端：聊天消息里过滤掉压缩消息（不显示气泡），轨迹视图把
`metadata.kind = 'compaction'` 映射成现有 `compaction` 记录（摘要作为 output）；
收到 assistant 上的 `metadata.compaction` 后重新拉一次 `session.messages` 并
`setMessages`，让后续轮次基于压缩后的历史。

## 多工作区

- 会话行已有的 `location` 成为唯一工作区归属。建会话时 `realpath` 后写入。
- `/v1/chat` 用会话的 `location` 作为工具根；运行前再 `realpath` 一次，目录不存在
  返回 400 `workspace`。
- `/v1/sessions?location=` 精确过滤，供左栏按工作区懒加载；不带 `location` 时
  保持全局分页。
- 数据库新增索引 `session(location, updated)`，启动时 `CREATE INDEX IF NOT EXISTS`，
  不改表结构、不升 `user_version`。
- 不提供 `/v1/workspaces`。渲染端本地维护「已知工作区」列表（当前目录 + 用户手动
  添加的目录），工作区名称默认 `basename`，重命名只存在本地。
- 渲染端拿不到 `realpath`：添加工作区、以及连接时拿到目录后，先调
  `GET /v1/locations/resolve?path=` 取 canonical location 再入列表/分组，避免
  软链接或 `..` 路径和会话行里的 `location` 对不上。
- 会话列表的 `location` 与 `Project` 结构对应：渲染端用 canonical location 当
  `projectID`，会话仍按 location 分组。

## 文件与生成接口

- `/v1/files` 只服务文本配置编辑（自定义模型/角色、身份指令），M3 不做目录列表、
  不做二进制。`path` 必须落在该 location 内，复用 `resolveWithin`。写请求
  `{ content }`，单文件上限 1MB。
- `/v1/generate` 用 `generateText`，带模型选择但不带工具；`prompt` 上限 64KB；
  返回 `{ text }`。用于「存为技能」的 AI 重写。`location` 必填或取默认，模型与
  角色都按该 location 解析，否则非默认工作区会拿到错的模型目录。

## 鉴权与 CORS

- 保持 Bearer token。Electron 每次启动 `issueToken(30 天)`，通过 IPC 交给渲染端；
  手动启动打印 URL + token。
- `LaneServerOptions.cors?: string[]`：命中 Origin 时回
  `Access-Control-Allow-Origin`、`Vary: Origin`、允许
  `authorization, content-type` 与 `GET,POST,DELETE,OPTIONS`；`OPTIONS` 在鉴权前
  返回 204。不用 cookie，不设 `Allow-Credentials`。
- 默认允许 `http://localhost:5173`；Electron 传 dev origin 集合。

## Electron 内嵌

- 新增 `packages/kernel/src/embedded-host.ts`：监听 `process.parentPort`：
  - `start { dataDir, cors, defaultLocation? }` → 开 DB `${dataDir}/lane.db`、
    配置 `${dataDir}/lane.json`、起 server、回 `{ type: 'ready', url, token }`；
  - `stop` → 关闭 server 与 DB 后退出。
- 构建：desktop 的 `build` 脚本先清 `dist-electron`，再用
  `bun build packages/kernel/src/embedded-host.ts --target node --outfile
  apps/desktop/dist-electron/lane-host.mjs` 打包内核（依赖一并打进），最后 `tsc`。
- `apps/desktop/src/embedded.ts` 改为 fork `lane-host.mjs`，返回
  `{ url, token }`；`LocalService` 去掉 username/password。
- 删除 `apps/desktop/src/embedded-host.ts`，`apps/desktop/src/service.ts` 的
  数据目录改为 `<userData>/lane/`；旧 `opencode-embedded/` 目录完全不读。
- 从 `apps/desktop/package.json`、`apps/web/package.json` 删除
  `@opencode/*`（以及只服务于旧内嵌的 `@effect/platform-node`、`effect`）。
  `check:embedded` 改为验证 `GET /v1/health`（带 token）与新宿主。
- 删除 `packages/kernel/src/migrate.ts`、`packages/kernel/test/migrate.test.ts`、
  `LaneServerOptions.legacyDatabasePath` 以及 server 启动时的迁移调用。

## 渲染端迁移

### 客户端

- `Conn = { baseUrl, token, directory }`；`makeClient` 返回 `LaneClient`。
- `LaneClient` 扩展：session list/create/get/update/delete/messages/interrupt、
  model/agent/skill list、file read/write、generate。
- `@opencode/client` 及所有 `@opencode/*` 从 `apps/web` 移除；DTO 由
  `@lane/lane-protocol` 提供。

### 旧运行时清理

所有旧运行时痕迹一起删，不留下半套：

- `apps/web/src/core/lib/client.ts` 重写为 Lane 客户端；删 Basic 认证、`makeClient`
  的 `OpenCode.make`。
- 删除 `useChatSession.ts`；`QuestionPrompt` 保留，表单类型换成 `LaneForm`。
  `PermissionModal`、`SkillPicker`、`AgentPicker`、`SessionList`、`useWorkspaces`、
  `useTrajectory`、`blocks.ts`、`trajectory.ts`、`Chat.tsx` 里的
  `@opencode/client` 类型全部换成 Lane 类型。
- `opencodeConfig.ts` 改名 `laneConfig.ts`，删除 `x-opencode-directory` 头、
  `location.reload`、`opencode.json`/`opencode.jsonc` 路径、Basic auth 说明。
- `CustomModelModal` 的供应商 `package` 写 `'openai-compatible'`，不再写
  `@opencode/ai/providers/...`；界面文案里的项目配置路径改 `.lane/lane.json`。
- `AgentPicker`、`CustomAgentModal`、`defaultAgents.ts`、`store.ts` 的注释与文案
  改指 `.lane/lane.json`。
- `SaveSkillModal` 的技能路径改 `~/.agents/skills`。
- Lane 身份指令里关于「底层框架名」「opencode framework」的句子删掉，只保留
  Lane 自述。
- `packages/protocol/index.d.ts` 里「与 `@opencode/client` 的 FormField 保持一致」
  这类注释删掉；协议结构不变，`apps/server` 与手机端不需要跟着改。
- `Connect.tsx` 文案改「连接 Lane 内核」；`apps/desktop/src/main.ts` 的 CORS
  注释改成 Lane server 的 origin 放行。
- `apps/desktop/src/embedded-host.ts` 删除；`preload.cts` 与 `bridge.ts` 的
  `opencodeConfig` 桥改名为 `laneConfig`，IPC handler 同步改名。
- `apps/desktop/src/ipc/config.ts` 的读写路径改 `<userData>/lane/lane.json`，
  `ensureIdentity` 写 `<userData>/lane/lane-identity.md`；
  `apps/desktop/src/ipc/skills.ts` 根改 `~/.agents/skills`，
  `apps/desktop/src/skill.ts` 的安装目标同步。

### 聊天

- `useLaneSession` 取代 `useChatSession`：内部用 `useLaneChat`（`useChat` +
  `DefaultChatTransport`），通过 `prepareSendMessagesRequest` 给每次请求带上
  `sessionID`、`model`、`agent`、`skills`。
- 打开工作区：`session.list({ location, limit: 1 })` 打开最近会话，没有则新建。
- 切换会话：拉 `session.messages` 后 `setMessages`；运行中禁止切换（沿现状）。
- 发送：`useChat.sendMessage`；用户消息 `metadata.skills` 保留技能标记。
- 中断：`chat.stop()`；服务端在响应断开时已有 abort。
- 重新生成：把本地消息截断到目标 user 消息，并在请求 body 里带
  `truncateAfter: <该 user 消息 id>`；服务端删掉其后的旧回答再重跑。不能只靠
  「发一份短历史」，否则服务端分不清是重新生成还是客户端没加载旧消息。
- 权限：从 messages 里 `approval-requested` 的 tool part 生成待审批队列；回复走
  `addToolApprovalResponse`，`sendAutomaticallyWhen` 自动续轮。M3 只有允许/拒绝，
  没有「总是允许」（AI SDK 审批是单次布尔）。
- 表单：从 `tool-question` 且状态为 `input-available` 的 part 生成待回答队列；
  回答/取消调 `POST /v1/sessions/:id/forms/:formID/reply`，不需要补发聊天请求，
  流会随工具结果继续。
- busy / activity / companion 由 `chat.status` 与 parts 推导。
- 服务端通过 `messageMetadata` 把 steps/output/error/compaction 写进流式
  assistant 消息，客户端无需额外拉取；只有收到 `metadata.compaction` 时才重新拉
  `session.messages`（压缩会删旧行）。

### 投影与组件

- 新增 `blocksFromUIMessages`：把 text / reasoning / `tool-<name>` part 映射到现有
  `Block[]`，状态从 tool part 的 `state` 推导（含 approval-requested / denied）。
  `Messages`、`PhoneConnect`、`usePhoneSync` 继续消费 `Block[]`。
- 新增 `formsFromUIMessages`：抽出待回答的 `tool-question` 表单，供
  `QuestionPrompt` 和手机同步共用。
- 新增 `stepsFromUIMessages`：读 assistant `metadata.steps` 生成 `StepInfo`；
  `useTrajectory` 改读 Lane 的 messages 分页，`buildTrajectory` 前做
  LaneMessage → `SessionMessageInfo` 适配。
- 模型选择器：`/v1/models?location=`，选择存 store，随每次请求发送；不再有
  `switchModel` API。
- 角色选择器：`/v1/agents?location=`，选择存 store，随请求发送。
- 技能选择器：`/v1/skills?location=`；选中技能随请求发送；保存后刷新列表即可，
  不再需要 `location.reload`。
- 存技能：`SaveSkillModal` 的「用 AI 重写」改调 `/v1/generate`。
- 自定义模型/角色与身份指令：桌面端全局配置走 `appBridge.laneConfig`
  （IPC 改名，读写 `<userData>/lane/lane.json`），项目级 agent 配置走
  `/v1/files`；浏览器版统一走 `/v1/files`。`opencodeConfig.ts` 改名
  `laneConfig.ts`，路径改 `.lane/lane.json`，去掉 `location.reload`。
- 身份指令：桌面端 `<userData>/lane/lane-identity.md`，浏览器版
  `<location>/.lane/lane-identity.md`；配置引用路径随之一致。
- 工作区列表：`useWorkspaces` 改为本地已知工作区 + 每个 location 的会话分页；
  `projectID` = canonical location；`Project` 结构由 location 拼出。添加工作区时
  先调 `/v1/locations/resolve` 归一化路径，只记录目录，不再向服务端「注册项目」。
- 连接页：密码字段改 token；浏览器版提示从内核 stdout 复制 token。
- 附件按钮在 M3 从聊天页移除；表单提问由 `question` 工具重新接上，不再依赖
  `session.form`。

## 手机同步

M3 同时交付手机远程与局域网直连两条链路，行为与现在一致，数据源换成 Lane 的
`Block[]`。

- **数据源**：`usePhoneSync(blocks, busy, form, ...)` 继续消费聊天页的
  `Block[]`；`blocksFromUIMessages` 保证 user / assistant 文本、notice、文件改动
  都能映射到 `PhoneMessage`。流式更新仍按 300ms 节流。
- **手机发消息**：手机经 Socket.IO 发 `chat message`，桌面端校验连接码后走
  `useLaneSession.send`，与桌面输入框同一路径；忙碌时忽略。
- **远程中继**：`apps/server` 与 `@lane/protocol` 保持现状（房间转发 + 校验），
  配对码 / QR 由 `requestPhonePairing` 生成。
- **局域网直连**：`apps/desktop/src/phoneLan.ts` 保持现状；桌面配对时启动端点，
  QR 带 `lan` 候选和 `token`，手机先探测直连、失败或断线回退中继。浏览器版没有
  `appBridge`，只走中继。
- **配对入口**：`PhoneConnect` 的扫码弹窗与 `startLanAgent` / `stopLanAgent`
  逻辑不变。
- **表单与审批**：表单来自 `question` 工具，桌面和手机都能回答；手机不能审批
  write/bash，审批只留桌面端。
- **切换会话**：手机只同步当前桌面会话；切换会话后下一次快照自然更新。

验收：`bun run check:phone-lan` 通过；手工扫码走中继与局域网各发一轮，手机能看到
流式文本、忙碌状态，能发送 prompt，也能回答 `question` 表单。

## 错误与安全

- 未知 model / agent / skill、非法 body → 400 `invalid-request`。
- 非法 location、目录不存在 → 400 `workspace`。
- 服务端没有可用模型 → 500 `internal`，不泄露供应商密钥或原始错误。
- 文件读写继续走 `resolveWithin`（词法 + realpath）；配置层读取的 `instructions`
  和技能路径都先校验在允许根内，技能 id 不允许路径分隔符。
- 表单回复必须校验会话归属与待结算状态；答案只接受 `string | number | boolean |
  string[]`，字段键必须来自该表单。
- 工具根取 session 的 canonical location；不允许请求体临时指定工具根。

## 验收

- M3a：`bun run test`、`npx tsc -p packages/kernel/tsconfig.json`、
  `bun run build` 全绿；新增测试覆盖 lane.json 的 `providers` / `agents` /
  `modelID`、按请求选模型、角色隔离、`~/.agents/skills` 的列表/注入/lock 保护、
  location 工具根隔离、step 落库与流式 metadata、分页历史合并不丢旧消息、
  `truncateAfter`、`/v1/locations/resolve`、`/v1/files` 越界、`question` 工具
  的表单映射与回复（含取消、错误会话 404、重复回复 409）、CORS 预检。
- 压缩：`pruneMessages` 先裁掉旧 reasoning/tool 内容且不落库；仍超阈值时生成
  system 摘要消息并落库，最近 6 条保持原样；上游超长错误触发一次压缩重试；摘要
  失败退化为机械截断；重启后压缩消息仍在。
- M3b：`npx tsc -p apps/web/tsconfig.json`、`npx tsc -p apps/desktop/tsconfig.json`、
  `bun run build`、`bun run build:app`、更新后的 `check:embedded` 与
  `bun run check:phone-lan` 通过。`npx tsc --noEmit -p apps/mobile/tsconfig.json`
  也要过（手机端不改协议实现，只确认类型没被带坏）。
- 依赖清理：`apps/web`、`apps/desktop/src`、`packages/kernel` 里没有
  `@opencode/*` import；`apps/web`、`apps/desktop` 的 package.json 不含
  `@opencode/*`；配置读写只出现 `lane.json`；`migrate.ts` 与
  `legacyDatabasePath` 已删除，空数据目录能直接启动。
- 手工：桌面端启动后能流式对话、审批 write、切模型/角色/技能、两个工作区各自读写
  自己的目录、重启后会话与轨迹 step 仍在。

## 已知回归（M3 接受）

- 没有 git 根归并：同一仓库的父子目录会显示为两个工作区。
- 消息只有 `metadata.created` 与 step 时间，没有逐 part 时间；轨迹的细粒度时序
  用消息时间与 step 时间近似。
- 压缩只有自动阈值与上游超长重试；没有手动 `/compact`、后台预计算、按 token
  精确保留窗口。
- 技能只读 `~/.agents/skills`：原有 `~/.config/opencode/skills` 里的自定义技能
  不会自动迁移，需要手动移过去；项目级技能目录不再读取。
- 旧 `opencode-embedded/opencode.json` 的供应商与角色配置不迁移，需要在
  `lane.json` 里重新填；旧会话历史不导入，也不提供导入入口。
- 没有「总是允许」审批；附件仍禁用。
- 挂起表单只存在内存：服务重启后未回答的表单丢失，回复会得到 404。
- 联网搜索不在 M3。
- 轨迹上下文面板只有标签，没有指令全文。
- 工作区重命名只存本地，不跨设备/服务端同步。
- 浏览器版需要手动启动内核并填 token。
