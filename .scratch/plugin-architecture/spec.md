# 插件化架构准备（Lane Plugin Host）

**Status:** ready-for-agent

## Problem Statement

Lane 的内核目前把工具、模型适配、权限审批、技能来源、会话/消息存储和视图映射都写死在少数几个模块里。新增一个能力通常要同时修改内核装配、HTTP 层和渲染端的映射；没有稳定的扩展契约，也无法按运行环境组合不同能力。

这带来几个直接问题：

- 想加商品搜索、外卖、打车、远程浏览器等能力时，只能继续往内核里加分支，无法作为独立模块开发、启用、停用或替换。
- 想让桌面本地、托管沙盒、CLI、测试使用不同能力组合时，没有 profile 概念。
- 工具结果和 UI 卡片仍然耦合在渲染端的固定映射里；新增一种卡片就要改前端代码。
- 会话/消息存储和 SQLite 绑死，无法按沙盒换成远程数据库、内存实现或其它后端。
- 未来要做第三方插件、插件市场或多租户时，缺少权限、生命周期、版本和依赖这些基础契约。

## Solution

引入一个轻量的插件宿主和插件契约，先做到“内置能力插件化、行为不变”：

- 插件通过统一的 Context 注册工具、模型适配器、视图、策略、技能来源和存储提供者；注册是 effect，卸载时撤销。
- 现有内置工具（文件、shell、搜索、web、question）先包装成内置插件，agent 循环和 HTTP 行为保持不变。
- 会话/消息存储抽出 `SessionStore` 提供者接缝，SQLite 作为内置提供者；内核不再直接依赖 `node:sqlite`。
- 视图从硬编码映射升级为“描述符 + 注册表”，内置卡片继续可用，未知视图有回退。
- 用 profile / 配置分层描述不同运行组合：先落桌面本地，托管沙盒留接口。
- 不为第三方插件加载、市场、Cordis 或进程隔离提前买单；先把契约和内置迁移做好。

## User Stories

1. 作为 Lane 维护者，我想新增一个工具时只写一个插件并注册，不用改 agent 循环，以便降低新能力的接入成本。
2. 作为 Lane 维护者，我想替换模型适配器而不 fork 内核，以便接入不同供应商或代理。
3. 作为 Lane 维护者，我想在插件卸载时自动撤销它注册的工具、视图和事件监听，以便避免残留状态。
4. 作为 Lane 维护者，我想在插件初始化失败时只禁用该插件并记录错误，而不是让整个内核启动失败，以便隔离故障。
5. 作为插件开发者，我想拿到一个有类型的 Context（tools/models/views/policy/skills/storage/events/config/logger），以便不靠猜内核内部结构写插件。
6. 作为插件开发者，我想声明插件的 id、版本、API 版本、类型和权限，以便宿主做兼容性和安全校验。
7. 作为插件开发者，我想用 schema 声明配置，以便宿主校验配置并给出清晰错误。
8. 作为插件开发者，我想声明依赖的其他插件或能力，以便加载顺序和缺失依赖有明确行为。
9. 作为插件开发者，我想给工具声明输入 schema、输出 schema 和模型可见的渲染，以便参数校验和 prompt 组装自动完成。
10. 作为插件开发者，我想给工具声明一个或多个视图描述符，以便 UI 能渲染对应卡片，而不是靠工具名硬编码。
11. 作为插件开发者，我想视图 presenter 是纯函数、可回放，以便历史消息重放不依赖实时 I/O。
12. 作为插件开发者，我想在工具执行前后挂 hook，以便做策略、审计、指标或结果改写，而不用改循环。
13. 作为插件开发者，我想注册一个策略处理器（allow / deny / ask），以便对写文件、执行命令、支付等动作做统一管控。
14. 作为插件开发者，我想注册技能来源，以便技能可以来自本地目录、远程仓库或未来的市场。
15. 作为插件开发者，我想把注册限定到某个会话或 agent 范围，以便不同任务使用不同能力集。
16. 作为插件开发者，我想在开发时热替换插件并看到注册被正确撤销，以便快速迭代。
17. 作为插件开发者，我想有一套测试工具（假 Context、假模型、注册断言），以便不启动完整应用就能测插件。
18. 作为 Lane 用户，我想现有工具、审批、表单、文件 diff、搜索和终端卡片的体验保持不变，以便升级是无感的。
19. 作为 Lane 用户，我想多会话后台运行、按会话模型/权限/角色继续工作，以便插件化不破坏已有功能。
20. 作为 Lane 用户，我想插件出错时只影响对应工具或视图，不影响其他会话和任务，以便任务可以继续。
21. 作为 Lane 用户，我想未知或缺失的视图降级为文本/JSON，而不是白屏或崩溃，以便历史消息始终可读。
22. 作为 Lane 用户，我想在离线/本地模式下继续使用内置插件，以便不依赖外部服务。
23. 作为 Lane 用户，我想看到清晰的审批信息（工具、参数、风险），以便在插件化后仍然知道自己在授权什么。
24. 作为 Lane 维护者，我想按 profile 启用/禁用插件，以便桌面本地、托管沙盒、CLI 和测试使用不同组合。
25. 作为 Lane 维护者，我想按全局/项目/沙盒层覆盖插件配置，以便同一插件在不同环境有不同参数。
26. 作为 Lane 维护者，我想列出当前加载的插件、版本、状态和注册项，以便排查“为什么这个工具没出现”。
27. 作为 Lane 维护者，我想在插件 manifest 不兼容时拒绝加载并给出原因，以便避免运行期奇怪错误。
28. 作为 Lane 维护者，我想让内置插件和未来第三方插件使用同一套契约，以便不用维护两套扩展机制。
29. 作为 Lane 维护者，我想让插件声明的权限（fs/shell/net/credentials/payment）在调用时被检查，以便为未来的第三方插件和多租户打基础。
30. 作为 Lane 维护者，我想让注册表对重复 id、重复工具名和冲突视图有确定的优先级规则，以便组合多个插件时行为可预测。
31. 作为 Lane 维护者，我想在不改渲染端映射的情况下新增一种卡片类型，以便 UI 扩展和内核扩展解耦。
32. 作为 Lane 维护者，我想把 agent 循环和 HTTP 路由继续留在核心，只把会话/消息存储抽成提供者接缝，以便插件化不变成一次性重写。
33. 作为未来的平台运营者，我想按 sandbox 或租户启用插件集，以便不同用户或环境有不同能力（本期只预留接口）。
34. 作为未来的插件市场参与者，我想插件有稳定的 API 版本和权限声明，以便第三方插件可以被安全评估（本期不实现市场）。
35. 作为 Lane 维护者，我想把会话/消息存储从 SQLite 换成 Postgres、远程服务或内存实现，而不用改 HTTP 路由和 agent 循环，以便同一套内核适配不同部署形态。
36. 作为 Lane 维护者，我想用同一个存储契约测试套件跑 SQLite 和假存储实现，以便提供者行为一致、可回归。
37. 作为 Lane 维护者，我想按 sandbox/profile 选择存储提供者和配置，以便托管沙盒和本地桌面各自使用合适的后端。
38. 作为 Lane 用户，我想换存储提供者后会话列表、消息分页、标题更新和删除行为保持不变，以便升级无感。
39. 作为插件开发者，我想实现一个存储提供者时拿到明确的原子性、游标、排序和错误契约，以便不用猜内核的写入语义。
40. 作为 Lane 维护者，我想存储提供者初始化失败时只禁用该提供者并给出清晰错误，而不是带着半初始化状态启动，以便避免数据损坏。

## Implementation Decisions

### 总体

- 采用**轻量插件宿主**，不引入 Cordis 或完整 DI 框架。契约形状参考 DeepSeek Harness 的 Cordis 插件模型（services + events + reversible effects），但实现保持小而可控。
- 新增一个与 UI/Express 无关的插件契约包（暂定 `@lane/lane-plugin`）：manifest、Context、注册表、生命周期、版本与权限类型。内核依赖它并负责装配；渲染端只通过 `@lane/lane-protocol` 消费视图描述符类型。
- 现有 agent 循环和 HTTP 路由保留在核心，不插件化；先插件化工具、模型适配器、策略、技能来源、视图和会话/消息存储提供者。
- 所有注册返回 disposer；插件卸载或初始化失败时按注册顺序逆序撤销。重复注册、依赖缺失、版本不兼容都返回明确错误。

### 插件契约（形状决策）

```ts
type LanePlugin = {
  manifest: {
    id: string;
    version: string;
    apiVersion: string; // 宿主支持的插件 API 主版本
    kind: 'tool' | 'model' | 'view' | 'policy' | 'skill-source' | 'storage' | 'domain';
    permissions: Array<'fs.read' | 'fs.write' | 'shell' | 'net' | 'credentials' | 'payment'>;
    configSchema?: unknown; // zod schema
    dependencies?: Record<string, string>; // plugin id -> semver range
  };
  setup(ctx: PluginContext): void | Promise<void>;
  dispose?(): void | Promise<void>;
};

type PluginContext = {
  tools: {
    register(tool: RegisteredTool): Disposer;
    get(name: string): RegisteredTool | undefined;
  };
  models: { registerAdapter(adapter: ModelAdapter): Disposer };
  views: { register(kind: string, definition: ViewDefinition): Disposer };
  policy: { register(handler: PolicyHandler): Disposer };
  skills: { registerSource(source: SkillSource): Disposer };
  storage: { register(provider: StorageProvider): Disposer; use(id: string): void };
  events: { on(event: PluginEvent, handler: Handler): Disposer };
  config: unknown; // 按 manifest.configSchema 校验后的配置
  logger: Logger;
};
```

类型形状来自设计讨论，具体字段名在实现时可微调，但“manifest + setup/dispose + 按能力注册 + disposer”这一层是决策。

### 注册表与生命周期

- 注册表按能力分组：tools、models、views、policy、skills、events。每个注册有唯一 id/name 和来源插件。
- 重复 id/name 默认报错；视图 kind 允许按 profile 覆盖，但同一 profile 内冲突报错。覆盖规则在 diagnostics 中可见。
- 注册按插件加载顺序生效；卸载时逆序撤销。初始化中途失败要回滚已完成的注册。
- 支持 scoped registration（按 session/agent）用于未来的按会话能力集；本期先实现全局作用域，接口保留 scope 参数。
- 插件加载状态：registered / active / failed / disabled；失败只影响该插件，并在日志/诊断接口中可见。

### 事件与策略

- 事件分层参考 dsh：turn/step/model/tool 的 pre/post/result 钩子；需要拦截的钩子采用 waterfall（监听器必须调用 `next()` 才能继续），需要观察的采用普通事件。
- 工具执行策略优先走 `tools/pre-execute` 类钩子；策略处理器返回 allow / deny / ask，`ask` 接入现有 PermissionModal。
- 现有 `permissionMode`（read-only / workspace / full）迁移为一个内置策略插件的配置，行为不变。
- 事件监听必须可撤销；插件卸载后不得再收到事件。

### 内置能力的插件拆分

- 工具按能力组拆成内置插件：文件读写编辑、shell、grep/glob 搜索、web 搜索、question 表单。每个插件内部注册多个工具，避免插件数量爆炸。
- 模型适配器从现有供应商构造逻辑中抽出 `ModelAdapter` 接缝；OpenAI 兼容适配器作为内置插件。
- 技能来源抽象为 `SkillSource`；本地 `~/.agents/skills` 作为内置来源。
- 视图注册表放在渲染端共享层：kind → schema + 组件；内置视图包括文本、文件 diff、终端、read、search、web、question、approval；未知 kind 回退为通用卡片/文本。
- 视图描述符随消息持久化，presenter 必须纯函数、可回放；不得在 presenter 中做 I/O 或读取实时会话状态。
- 内置插件的 manifest 也声明权限；它们默认是可信插件，但仍走统一的注册和卸载路径。

### 存储接缝与契约

- 会话/消息持久化抽象为 `SessionStore` 提供者；内核不再直接持有 `node:sqlite` 连接。SQLite 作为内置提供者，保留现有 schema、游标、排序和 `user_version` 行为。
- 一个内核实例只激活一个存储提供者；由 profile/config 选择 id。`ctx.storage.register(provider)` 注册，`ctx.storage.use(id)` 选择。
- 存储契约（形状决策）：

```ts
type StorageProvider = {
  id: string;
  open(options: { dataDir: string; config?: unknown }): Promise<SessionStore>;
};

type SessionStore = {
  close(): Promise<void>;
  createSession(input: { location: string; title: string }): Promise<StoredSession>;
  getSession(id: string): Promise<StoredSession | undefined>;
  listSessions(input: {
    location?: string;
    limit: number;
    cursor?: string;
    archived?: boolean;
  }): Promise<{ data: StoredSession[]; next: string | null }>;
  updateSessionTitle(id: string, title: string): Promise<StoredSession | undefined>;
  deleteSession(id: string): Promise<boolean>;
  appendMessage(sessionID: string, message: UIMessage): Promise<{ seq: number }>;
  mergeMessages(
    sessionID: string,
    messages: UIMessage[],
    options?: { truncateAfter?: string; authoritativeMetadata?: boolean }
  ): Promise<void>;
  replaceMessages(sessionID: string, messages: UIMessage[]): Promise<void>;
  listMessages(
    sessionID: string,
    options: { limit: number; cursor?: string }
  ): Promise<{ data: UIMessage[]; next: string | null }>;
  listAllMessages(sessionID: string): Promise<UIMessage[]>;
  countSessions(): Promise<number>;
  getMeta(key: string): Promise<string | undefined>;
  setMeta(key: string, value: string): Promise<void>;
};
```

- **异步边界**：契约全部返回 Promise；SQLite 提供者内部包装同步调用，内核调用点统一 `await`。这是本期最大的机械改动。
- **游标不透明**：内核把 cursor 当字符串传递，provider 负责编码/校验；非法游标抛契约包导出的 `InvalidCursorError`，`truncateAfter` 目标不存在抛 `MessageNotFoundError`，server 继续映射为 400。
- **排序与分页**：会话按 `updated DESC, id DESC`；消息按 `seq DESC`；limit 收敛到 1..200。换 provider 不得改变这些语义。
- **写入原子性**：`appendMessage` 原子分配 `seq = max+1` 并递增会话 `updated`；`mergeMessages`/`replaceMessages` 原子执行；merge 对既有 `created/steps/context/compaction/output/error` 的保留规则不变。
- **provider 拥有 schema 与迁移**：`open` 幂等；跨 provider 的数据迁移/导出不在本期。
- **失败隔离**：provider 初始化失败必须关闭已打开资源并抛出；宿主禁用该 provider，不带半初始化状态启动。

### Profile 与配置分层

- 定义 profile 概念：一个 profile 是插件列表 + 配置覆盖层。首批 profile：`desktop-local`（当前桌面/浏览器本地行为）、`headless`（CLI/自动化）、`test`（假模型/假工具）。`hosted-sandbox` 只预留结构，不实现控制面。
- 配置分层：全局配置 → 项目配置 → profile 覆盖 → 运行时 patch。插件配置先按 manifest schema 校验，再合并。
- 桌面端默认加载与当前行为等价的 profile；现有用户不感知插件列表。

### 安全与版本

- manifest 的 permissions 是声明，不是能力本身；宿主在调用工具/访问 fs/shell/net/credentials 时检查权限。内置插件默认授予声明的权限。
- 第三方插件加载、签名、进程隔离、市场不在本期；但 manifest、权限和 API 版本要为其留好位置。
- 插件 API 采用主版本兼容：宿主拒绝不支持的主版本；依赖用 semver range，缺失/冲突时拒绝加载并说明原因。
- 诊断接口：提供只读的插件列表（id、version、status、registrations），供测试和未来 UI 使用；本期可以只通过内核 CLI/日志暴露，具体形式在实现时定。

### 迁移顺序

1. 契约包 + 宿主 + 注册表 + disposer + 诊断；用测试 harness 验证生命周期。
2. 把现有 7 组工具包装成内置插件，`buildAgentTools` 改为消费注册表；HTTP `/v1/chat` 行为不变。
3. 模型适配器、技能来源、权限策略、SQLite 存储提供者插件化；`permissionMode` 迁移为策略配置。
4. 视图描述符 + 渲染端注册表；把文件 diff、终端、search、web、question 的映射迁入，保留通用回退。
5. profile 与配置分层；桌面 profile 对齐现有行为；headless/test profile。
6. 为未来的第三方插件、托管沙盒、领域插件保留接口；本期不实现。

## Testing Decisions

好的测试只断言外部可观察行为：插件的注册/卸载效果、HTTP 响应和消息流、视图解析结果；不测私有字段、内部函数或实现细节。

**首选接缝（按优先级）：**

1. **插件宿主 API（新接缝，最高层）**：通过 `createPluginHost` / `PluginContext` 注册工具、模型、视图、策略和存储提供者，断言重复注册、依赖/版本错误、初始化失败回滚、卸载撤销、scoped 注册。这是整个功能的主接缝，存储也通过它注册和选择，不按插件类型新增测试接缝。
2. **现有 `/v1/chat` HTTP 接缝**：用 mock model 和内置插件跑一轮真实请求，断言工具调用、审批、表单、错误和落库行为与改造前一致。这是验证“内置插件化不改变用户行为”的最高层接缝。
3. **渲染端视图解析接缝（纯函数）**：给定 `ViewDescriptor` 和注册表，断言解析到正确组件、未知 kind 回退、版本不兼容回退；不引入新的 React 测试设施。

**测试模块：**

- 插件契约/宿主：manifest 校验、配置 schema、依赖/版本、生命周期、disposer、重复注册、失败回滚、诊断输出。
- 存储契约：同一套 provider 测试跑 SQLite（`:memory:` 和临时文件）与内存假实现，覆盖创建/读取/分页/改标题/删除、消息 seq 与顺序、merge/truncate、replace、非法游标、消息不存在、重开持久化、meta；断言原子性和排序语义。
- 内核集成：`/v1/chat` 的工具、审批、表单、错误路径；内置工具和 SQLite 提供者与原行为一致。
- 渲染端：`blocksFromUIMessages` 的视图描述符映射、未知视图回退、历史回放。
- Profile：桌面/headless/test 的插件组合与配置覆盖（可用宿主 API 断言，不启动 Electron）。

**先例：**

- 内核 `server.test.ts` 的 mock model + 真实 HTTP 请求写法。
- 内核 `agent.test.ts` 的工具与 step 断言。
- 内核 `db.test.ts` 的会话/消息/游标/重开持久化断言，直接改造成存储 provider 契约套件。
- 渲染端 `blocks.test.ts` / `blocks-ui.test.ts` 的 Block 投影测试。
- `apps/web/test/session-store.test.ts` 的 store 行为测试。
- `packages/lane-client/test` 的请求契约测试。

**不新增：** React 组件测试库、把 Electron 自动化纳入 CI。视图/审批/表单的交互继续用现有的手工 e2e。

## Out of Scope

- 引入 Cordis 或完整 DI/插件框架。
- 第三方插件安装、签名、市场、插件 UI 开发工具、生产环境热更新。
- 不可信插件的进程/沙盒隔离与权限编排（只定义 manifest 权限，不做执行隔离）。
- 托管控制面、多租户、每用户沙盒、远程浏览器。
- 商品/外卖/打车等具体领域插件。
- RSC/SSR 聊天卡片；视图仍是客户端注册表。
- 把 agent 循环、HTTP 路由、压缩、多会话运行态插件化。
- 远程数据库的部署/运维、跨 provider 的数据迁移或导出、workspace/附件/对象存储。
- 数据库 schema、现有 `/v1` 协议和用户可见行为的变更；SQLite 提供者保留现有 schema。

## Further Notes

- 参考 DeepSeek Harness 的 `docs/architecture.md`、`docs/cookbook/adding-a-tool.md` 和它的 capability seam / profile / bundle 设计；只借鉴形状，不照搬 Cordis 和完整包结构。
- 本 spec 与 `docs/adr/0001-agent-platform-control-plane-sandbox-and-view-protocol.md` 一致：插件化是平台化的前置，视图协议最终服务于多用户/沙盒/领域能力。
- 关键风险是过度抽象：本期只要求“内置能力可注册、可卸载、可组合、行为不变”，不要求第三方生态。若契约设计让你需要频繁改插件 API，优先缩小范围而不是增加框架。
- 存储插件化最大的机械成本是把现有同步 `db.ts` 调用改成异步边界；HTTP 路由已经是 async，主要改动集中在 `/v1/chat`、压缩、标题和测试。游标编码和两个错误类要迁到契约包，保证 server 的 400 映射不变。
- `SessionStore` 方法较多（会话 CRUD、消息写入、分页、meta），这是为了镜像现有 `db.ts` 行为、避免第二个存储接缝；如果实现后发现 meta 或 `listAllMessages` 只被内核内部使用，可以在后续版本拆小，但本期不提前拆。
