# ADR 0001：Agent 平台的控制面、每用户沙盒与视图协议

- **状态**：Proposed
- **日期**：2026-12-04
- **相关文档**：
  - `docs/superpowers/specs/2026-12-03-service-api-architecture-design.md`
  - `.scratch/multi-session/spec.md`
  - `packages/kernel`、`packages/lane-protocol`、`packages/lane-client`

## 背景

Lane 目前是本地优先的单用户产品：Electron 用 `utilityProcess` 启动一个单租户内核，渲染端通过 `/v1` + Bearer token 连接；浏览器版连接用户手动启动的内核。内核负责 agent 循环、工具、审批、SQLite、模型/角色/技能，所有文件和命令都在用户本机执行。

产品终局要做的不只是本地编码助手：

- 能力继续收口到内核 HTTP 服务，浏览器端支持多用户登录。
- 每个用户分配一个服务沙盒，手机端也能访问同一份状态。
- agent 除了读写文件、跑命令，还要能搜索商品、订外卖、打车。
- 不同能力有不同的交互形式：聊天里的卡片、结构化表单、审批，以及在气泡里登录/操作第三方网站。

这类形态可以参考 Meta Muse：每用户一个持久 VM，web/手机/WhatsApp 都连同一个 VM；浏览器由独立 broker 驱动、用户可接管；Sentinel 在 agent 运行时之外做授权和出网策略，agent 只拿替身 token；支付使用一次性卡号。Muse 的具体实现不是本 ADR 的要求，但它的边界划分值得借鉴。

同时要避免一个错误方向：把聊天里的 view/card 做成“每个气泡一个 SSR/RSC 服务端组件”。卡片数量多、内容动态、需要流式出现、需要历史回放和交互，这些特征和 RSC 的逐卡请求/树流模型不匹配。

## 决策

### 1. 控制面与沙盒分层，内核保持单租户

- 新增**控制面**：负责登录/身份、租户与权限、沙盒编排、路由、配额、计费、审计。
- 每个用户一个**沙盒**（容器或 microVM），沙盒内运行现有单租户内核、持久工作区卷、SQLite 和工具运行时。
- **不把现有内核改造成共享多租户进程**。`running` Map、内存表单、上传任务、单文件 SQLite 都按“一个沙盒一个内核”复用，避免大范围重写和故障放大。
- 浏览器/手机不直接持有沙盒长期 token：控制面签发短时凭证，控制面到沙盒走私有网络/mTLS，客户端只与控制面通信（或由控制面反向代理沙盒的 `/v1` 和流）。
- 本地桌面模式保留：本机直接连接内嵌内核，不经过控制面；同一套内核和协议。

### 2. 会话与运行态归沙盒，不归 Web 服务端

- 会话、消息、文件、运行态、审批/表单状态以沙盒内内核为准。
- 控制面只做路由和聚合，不成为第二份卡片/会话状态来源。
- 托管模式需要补：
  - `/v1/runs` 或等价事件流，让控制面/多客户端订阅运行中、待审批、待表单。
  - 可恢复的长连接（SSE/WS + 断线重放）。
  - 表单、审批从纯内存迁到可持久化的交互状态，沙盒重启不丢。
  - 手机推送：审批、表单、任务完成。

### 3. View/Card 使用受控描述协议，不用 RSC 作为主路径

在 `@lane/lane-protocol` 定义 `ViewDescriptor`：

```ts
type ViewDescriptor = {
  kind: string; // 白名单内的视图类型，如 product-card / order-card / trip-card
  version: number;
  props: JsonObject; // 由 zod schema 校验
  actions?: ViewAction[]; // 声明式动作，不允许任意代码
};
```

- **动态的是数据和选择，不是服务端组件代码**。agent 只能输出白名单内的 `kind` 和受控 props。
- 客户端维护 `kind → lazy React 组件` 注册表；未知 kind 退化为文本/JSON，不崩溃。
- 流式：使用 AI SDK UI message stream 的自定义 data part（如 `data-lane-view`）增量发送 props；客户端先渲染骨架/部分数据，结束时再做一次 schema 校验。
- 历史回放：视图只依赖消息里的 `ViewDescriptor`，不依赖二次服务端渲染；离线/断线重连可复现。
- 第三方/开放卡片：使用沙箱 iframe 或插件协议隔离，不把 RSC 树开放给外部组件。
- SSR/RSC 的适用范围：TanStack Start 用于官网、应用外壳和**独立工件/预览页**（报告、仪表盘、生成的网页）；聊天卡片保持客户端渲染。

### 4. 授权与凭证在 agent 运行时之外

- 新增宿主侧/控制面侧的**授权器**（可参考 Sentinel 的角色）：
  - 决定行动是允许、拒绝还是需要用户确认。
  - 出网策略、连接器权限、支付/下单权限在授权器执行，不交给 agent。
- 高风险动作（支付、下单、打车、提交表单）必须：
  - 两阶段确认：agent 产出“待确认卡片”，用户在**App 级 UI**确认后才执行；
  - 展示金额、商家、地址、时间等关键字段；
  - 具备限额、幂等键、回执和取消路径；
  - 审批 UI 不与不可信的聊天/网页内容混在一起，降低提示注入诱导批准的风险。
- 凭证使用替身 token/短期凭证，真实凭证由授权器或凭证库在边界替换；agent 和卡片组件都不可见。
- 一次性支付凭证（如 Muse 的一次性卡号）作为目标能力；在接入支付前不承诺。

### 5. 第三方网站操作使用远程浏览器

- 气泡内“登录其他网站”不依赖 iframe：`X-Frame-Options`、CSP、第三方 cookie 会阻断。
- 沙盒内运行 Chromium/Playwright，由独立 browser broker 持有 CDP 连接；agent 读取无障碍树或受控的页面快照，不直接执行页面 JS。
- 画面/事件串流到气泡，用户可随时接管输入；登录凭证只进沙盒浏览器，agent 不可见。
- 登录态按用户/沙盒隔离，不跨会话复用；敏感提交回到 App 级确认。

### 6. 工具领域化，不把垂直业务写进 agent 主循环

- 商品、外卖、打车等做成 **tool provider / plugin**：声明输入 schema、确认策略、限额、幂等和回执。
- 优先官方 API/OAuth；网页自动化只作为兜底。
- agent 主循环只知道“调用工具 + 渲染 view”；领域交互由 provider 的 view 描述和动作处理器承担。

## 后果

### 正面

- 复用现有单租户内核和 `lane-protocol`/`lane-client`，多用户能力主要落在控制面和沙盒编排。
- 沙盒隔离把用户代码、浏览器、凭证和网络出口关在边界内；本地模式仍可离线使用。
- 卡片协议可扩展、可回放、可流式，不把服务端组件树引入聊天流。
- 授权/凭证与 agent 分离，为支付、下单等现实副作用留出可信边界。

### 负面 / 成本

- 控制面、沙盒编排、配额计费、审计是新的平台工程量。
- 每用户常驻沙盒有成本，需要空闲挂起/恢复和冷启动策略。
- 远程浏览器串流有延迟，适合“必须网页操作”的场景，不适合所有卡片。
- View 协议需要版本兼容；注册表和 schema 会持续增长。
- 托管模式改变了“数据只在本机”的产品叙事，需要明确隐私边界和用户选择。

### 风险

- 提示注入：网页/文件内容仍可能诱导 agent 或用户；需要不可信内容标记、分类器、出口策略和审批隔离。
- 沙盒逃逸：容器/VM 边界是安全核心；Muse 的公开安全研究已展示这类系统的攻击面。
- 合规：支付资质、平台 ToS、隐私和数据跨境；网页自动化能做的，不一定被允许做。
- 第三方 API 可用性：平台限制 agent 访问时，网页自动化不是万能兜底。

## 备选方案

- **每个气泡用 RSC/SSR 渲染**：协议不匹配、回放成本高、交互仍需客户端、动态组件代码带来安全风险；拒绝作为主路径。
- **iframe 嵌入第三方网站完成登录**：大量站点禁止 iframe，cookie 策略也不可靠；拒绝。
- **所有用户共享一个多租户内核**：需要重写运行锁、表单、上传、SQLite 和权限模型，故障半径大；拒绝作为第一阶段方案。
- **浏览器直连沙盒并持有长期 token**：鉴权、配额、撤销和审计难以收口；拒绝。
- **纯本地、不做控制面**：保留为本地模式，但不能支撑浏览器多用户和手机跨设备访问。

## 待决问题

1. 沙盒运行时选型：容器、microVM 还是托管沙盒服务；冷启动/挂起/恢复指标。
2. 控制面认证：自建账号还是 OIDC；桌面本地模式如何与托管账号并存。
3. ViewDescriptor 的具体 schema、版本策略和首批卡片类型。
4. `/v1/runs` 与可恢复流的协议；表单/审批的持久化模型。
5. 浏览器 broker 的实现与安全边界；无障碍树/截图/输入的传输格式。
6. 首批领域 provider（商品搜索 → 卡片 → 确认 → 官方 API 下单）的合规与支付方案。
7. 配额、计费、审计日志和滥用防护。

## 实施顺序（建议）

1. 定义 `ViewDescriptor` + 客户端注册表，把现有审批、表单、文件 diff 收进同一套模型。
2. 控制面 + 沙盒主管：认证、路由、每用户一个现有内核；先不做浏览器和支付。
3. 远程浏览器最小闭环：沙盒内 Playwright，气泡内画面 + 登录交接，只读浏览和单步操作。
4. 一个领域垂直跑通：商品搜索 → 卡片 → App 级确认 → 官方 API 下单。
5. 平台能力：配额、计费、审计、手机推送、跨客户端运行态。

## 参考

- [Inside Meta Muse: Browser, Sentinel and the Shared-Kernel Boundary](https://nebusec.ai/research/inside-meta-muse/)
- [Meta Muse: The Personal AI Agent, Explained](https://www.eigent.ai/blog/meta-muse-personal-ai-agent)
- [Meta Muse Explained: What It Is, How It Works, and What It Can Do](https://www.kdnuggets.com/meta-muse-explained-what-it-is-how-it-works-and-what-it-can-do)
- [How Meta designed Muse (Alex Cornell, Lenny's Newsletter)](https://www.lennysnewsletter.com/p/how-i-ai-how-meta-designed-muse-with)
