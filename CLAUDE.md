# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

bun workspaces monorepo。桌面端已经换成 Lane 自研内核，不再依赖 OpenCode：

- `apps/desktop` — Electron 桌面壳（主进程、preload、打包脚本和内置资源）
- `apps/web` — 桌面端渲染界面（Vite + React，也可直接当浏览器版）
- `apps/mobile` — 手机 Web（TanStack Start SPA，扫码后使用）
- `apps/server` — 手机连接用的 Express + Socket.IO 中继服务（6060）
- `apps/welcome` — 产品官网（TanStack Start SSR + Nitro，部署 Vercel，单独有 `apps/welcome/CLAUDE.md`）
- `packages/kernel` — Lane 内核：AI SDK agent 循环、工具、权限审批、SQLite 会话/消息、模型/角色/技能、压缩、表单、Exa 搜索和 HTTP API
- `packages/lane-plugin` — 插件契约与宿主（manifest、注册表、加载/依赖排序、工具/模型/策略/技能/存储接缝）
- `packages/lane-protocol` — 桌面/浏览器渲染端与内核共享的 v1 协议（zod schema + AI SDK `UIMessage` 类型；按 `src/api/*.ts` 分 config / files / skills / info；通用视图线协议 `ViewDescriptor` / `ViewAction` / `ViewSurface` / `viewKey`）
- `packages/lane-views` — 内置视图目录：props schema/type、presenter、`kind/version/surface` 和 `viewsOfTool`；依赖 lane-protocol
- `packages/lane-client` — 渲染端用的 v1 HTTP 客户端（`createLaneClient` / `LaneClient`），web 和 e2e 测试共用
- `packages/lane-view-api` — 渲染端视图插件的类型契约（`ViewPlugin` / `ViewPluginApi`、宿主注入的 React/antd/zod 类型、经典 JSX 全局命名空间）和共享 `tsconfig.plugin.json`
- `packages/protocol` — 手机同步协议（事件名、`PhoneMessage`、表单和限额）；web/mobile/desktop 局域网直连共用，`apps/server` 刻意不依赖它（部署时要能脱离 monorepo 独立 `npm ci`）

桌面端是自包含的：Electron 用 `utilityProcess` 启动 `packages/kernel/src/host/embedded-host.ts`，内核监听 `127.0.0.1` 随机端口，渲染端只连它。旧 OpenCode 的包、配置、数据库和技能目录都不再读写，`lane.db` 从空库开始。

## Commands

包管理用 bun（根 `bun.lock`）。所有命令在根目录执行。

```bash
bun install
bun run clean            # 删除根/各 workspace 的 node_modules、dist、dist-electron、.output、release、.npm-bundle
bun dev                  # apps/web，Vite 固定 5173（strictPort，被占用直接失败）
bun run build            # 构建渲染进程到 apps/web/dist/
bun run build:app        # 编译 Electron 主进程 + 内核宿主到 apps/desktop/dist-electron/
bun run build:main       # 打包内核 CLI 到根目录 dist/kernel.mjs
bun run dev:server       # apps/server，6060
bun run dev:mobile       # apps/mobile，3000
bun run dev:welcome      # apps/welcome，3001（官网）

bun run electron:dev     # 编译主进程 + apps/web Vite + Electron（热更新）
bun run electron:start   # 构建 dist + 主进程后用 Electron 打开（离线）
bun run electron:package # 打包当前平台产物到 apps/desktop/release/
bun run electron:package:linux
bun run electron:package:linux:arm64
bun run electron:package:win
bun run electron:package:win:portable

bun run bundle:runtime   # 复制 agent-desktop 到 apps/desktop/.npm-bundle/
bun run test             # vitest run（注意不是 bun test）
bun run format           # Prettier（apps/mobile、apps/server、apps/welcome 在 .prettierignore 里）
bun run format:check
bun run lint             # 根目录 ESLint（apps/web、apps/desktop、packages/*）
bun run lint:fix

# 手动启动内核（浏览器版）
bun run build:main && node dist/kernel.mjs   # 打印 URL 和 token
```

单元测试用根目录 vitest（`vitest.config.ts` 配了 `@core/*`、`@lane/kernel`、`@lane/lane-protocol` 别名），用例在 `apps/web/test/`、`packages/kernel/test/`、`packages/lane-protocol/test/`。`apps/desktop` 里需要 Electron 的集成检查在 `apps/desktop` 目录跑 `bun run check:embedded`、`bun run check:phone-lan`。lint 用根目录 `eslint.config.js`（`typescript-eslint` + web 端的 react-hooks / react-compiler），`apps/welcome` 用自己的配置，`apps/mobile`、`apps/server` 暂不纳入。类型检查：

```bash
npx tsc -p apps/web/tsconfig.json
npx tsc -p apps/web/tsconfig.test.json  # test 目录（含被引用的 src）
npx tsc -p apps/desktop/tsconfig.json
npx tsc --noEmit -p packages/kernel/tsconfig.json
npx tsc --noEmit -p packages/lane-views/tsconfig.json
npx tsc --noEmit -p packages/lane-view-api/tsconfig.json
npx tsc --noEmit -p apps/mobile/tsconfig.json
```

`apps/welcome` 在自身目录跑 `bunx tsc --noEmit`。`apps/*/dist`、`dist-electron/`、`dist/`、`.npm-bundle/` 由脚本生成，不进 git。

## Architecture

- `packages/kernel/src/` — 内核，不含 UI：
  - `server/` — `index.ts` 只做装配；`context.ts` 初始化插件/存储和共享运行态；`routes/*` 每个请求一个 handler。
  - `agent/` — `index.ts`（`ToolLoopAgent`、`SYSTEM`、工具组装、权限模式、step 汇总、压缩触发、失败分类）、`compaction.ts`、`models.ts`、`agents.ts`、`skills.ts`、`policy.ts`、`builtinSkills.ts`、`defaults.ts`。`builtin-skills/*.md` 放内置技能正文（如 create-skill），构建时整目录复制到 bundle 旁，由 `builtinSkills.ts` 按 id 读取。
  - `tools/` — `index.ts`（read/write/edit/bash/grep/glob；`resolveWithin` 用词法校验 + realpath 防越界）、`documents.ts`、`forms.ts`、`websearch.ts`。
  - `storage/` — `node:sqlite` 的会话/消息 provider；消息按 `UIMessage` JSON 存，cursor 分页。
  - `config/` — `index.ts` 读取/合并配置与指令，`api.ts` 配置写接口。
  - `plugins/` — `builtinPlugins.ts` 内置插件，`profiles.ts` 内置 profile 组合。
  - `workspace/` — `locations.ts` 工作区路径解析。
  - `host/` — `embedded-host.ts` 是可执行宿主（监听 `process.parentPort`）和启动器，`main.ts` 是手动 CLI。
- `apps/web/src/web/` — 渲染进程入口与页面：`App`（连接态切换）、`Connect`、`Chat`。
- `apps/web/src/core/` — 渲染侧共用代码：`components/`、`hooks/`（`useLaneSession`、`useSessionChats`、`useLaneChat`、`useWorkspaces`、`useTrajectory`、`usePhoneSync`、`useThemeMode`、`useAttachments`）、`lib/`（`client`（包 `@lane/lane-client`）、`sessionStore`、`laneConfig`、`laneBlocks`、`sessionBootstrap`、`workspaces`、`store`、`socket`/`phone`、`bridge`、`blocks`、`trajectory`）、`styles.css`。所有内核请求都经 `makeClient(conn)` 返回的 `LaneClient`。
- `apps/desktop/src/` — Electron 主进程（独立 tsconfig，NodeNext，`rootDir: src`）：`main.ts` 静态服务 + 窗口；`embedded.ts` 起内核 utilityProcess；`service.ts` 决定 `<userData>/lane` 数据目录和 CORS；`ipc/` 暴露 Node 能力；`phoneLan.ts` 局域网手机端点；`skill.ts` 安装 agent-desktop。
- `apps/mobile/` — 手机页 `src/routes/phone.tsx`、监控页 `src/routes/index.tsx`；`src/lib/phoneSession.ts` 是模块级连接单例（切路由不重连、保持 LAN/中继/presence socket 和消息状态）；手机页固定一屏，只有消息区滚动，监控表格固定列宽后横向滚动；`vite.config.ts` 把 `/api`、`/socket.io` 代理到 6060。
- `apps/server/src/server.js` — Express 5 + Socket.IO；事件名与限额在 `packages/protocol` 和这里各保留一份；`phone join` 支持 `presence: true`（只记在线状态、不进房间），供局域网直连设备出现在监控页。

Electron 生产环境把 `apps/desktop/dist/`（构建时从 `apps/web/dist` 拷入）用写死端口的本地 HTTP 服务（`http://localhost:5173`）提供给窗口，而不是 `file://`——内核 CORS 按 Origin 放行，固定 origin 才能一次配好。dev 下直接加载 Vite。`apps/desktop` 的 `build` 会先清空 `dist-electron`，再用 `bun build packages/kernel/src/host/embedded-host.ts --target node --outfile dist-electron/lane-host.mjs` 打包内核，最后 `tsc`。

### 数据流

- 多会话：`useLaneSession` 每个连接创建一个 `sessionStore`（vanilla zustand），每个 session 挂一个常驻 AI SDK `Chat`（放在非响应式 Map）；当前可见会话通过 `useSessionChat` 的 `useChat({ chat })` 订阅，切走只换订阅对象，后台流继续消费。`useLaneChat` 的 `DefaultChatTransport` 向 `POST /v1/chat` 发完整 UIMessage 历史，REST 负责打开/分页/表单；消费 AI SDK UI message stream，没有自研 SSE 信封。
- 运行态：`sessionStore` 从每个 Chat 的 messages（250ms 节流）、status、error 回调推导 `runState`（idle/running/error、hasApproval、hasForm、待送达追问），只存在内存；左侧列表据此显示「运行中 / 待审批 / 待表单 / 错误」，运行中禁用删除但可重命名。一轮从 running 结束会触发 `onRunEnd`，按会话 location 刷新所属工作区列表。
- 会话生命周期：首次打开拉第一页（100 条），更早消息按会话保存 cursor；切回已加载的空闲会话直接用缓存。空闲会话按 LRU 保留约 20 个，active、运行中/错误、待审批/待表单、有待送达追问的不驱逐。模型、权限模式、角色按会话保存，新建会话从全局默认初始化。
- `/v1/chat` 不整段替换历史：先按 id `mergeMessages(clientHistory)`，`truncateAfter` 用于重新生成（删除目标消息之后的回答）；随后从 DB 读完整历史作为本轮输入。结束时把 `run.messages` 按 id 写回；压缩会用 `replaceMessages` 丢掉更早的历史。自动标题取 DB 里第一条 user 文本的前 30 字。
- 开发模式下（Electron 带 `--dev`，或手动内核 `NODE_ENV !== 'production'`）模型调用失败会把上游原始错误（含响应体，截断 2KB）写进 UI stream，直接显示在聊天页的错误 Alert；生产环境仍返回「模型调用失败」的脱敏文案。
- 运行中追问：`POST /v1/sessions/:id/steer` 把文本交给当前 run 的 `experimental_createSteering()`，在下一个 step 边界注入。追问以 `steering-message` part 出现在 assistant 消息里，随 `run.messages` 落库，下一轮由 `convertToModelMessages` 还原成 user 消息。渲染端 `pendingSteers` 按会话保存，切走仍会送达；本轮结束仍未送达时合并成一条普通消息补发；审批/表单挂起期间不补发；主动停止时未送达文本回到输入框。
- 运行完成/失败/中断由 `useChat` 的 status 与 assistant `metadata.output/error` 表达。单轮 step 上限由角色的 `steps` 配置决定，默认不限制；配置后达到上限会写 `metadata.stoppedByLimit` 并追加一条 system notice，用户输入「继续」可接着处理。
- 权限：AI SDK `toolApproval`。`permissionMode` 按会话保存，三档：`read-only`（write/edit/bash 审批）、`workspace`（write/edit 免审批，bash 仍审批）、`full`（全部免审批）。审批结果是单次布尔；弹窗在允许/拒绝之外提供「切换完全权限」，同时批准本次并让后续调用不再询问；手机端不能审批。
- 表单：`question` 工具的 `execute` 在服务端内存注册表里挂起，客户端用 `POST /v1/sessions/:id/forms/:formID/reply` 回答或取消；服务重启后未回答的表单丢失。
- 工具：read/grep/glob 只读；`read` 支持 `offset`/`limit` 按行分页，单次正文上限 100k 字符（整文件读取时截断并返回 `truncated`/`totalLength`）；`.pdf`/`.docx`/`.xlsx` 先抽文本再按文本读取（`documents.ts`，unpdf / mammoth / read-excel-file），旧版 `.doc`/`.xls` 提示另存；write/edit/bash 需审批；bash 在 workspace root 执行、10s 超时；`web_search` 优先用 `lane.json` 的 `exaApiKey` 或环境变量 `EXA_API_KEY` 走 Exa，模型属于官方 `api.deepseek.com` provider 时改用 DeepSeek 独立 Search API（`/v1/tools/search`，按次计费），都没有时才走 Exa 匿名免费层。
- 模型：`/v1/models?location=` 从合并后的 `lane.json` providers 构建；每个请求重新读配置、建模型，没有 reload。模型元数据优先级：模型配置 → 静态表 → 保守默认（text only、200k context、cost 0）。模型选择按会话保存；推理强度仍由模型的 `reasoningEffort` 配置决定，不按会话覆盖。
- 角色：`/v1/agents?location=` 读 `lane.json` 的 `agents`（过滤 `mode: subagent` / `hidden`）；`/v1/chat` 的 `agent` 随请求发送，角色选择按会话保存。角色写入走 `PUT/DELETE /v1/config/agents/:id` 和 `POST /v1/config/agents/seed`，只写项目 `.lane/lane.json`。instructions 顺序：`SYSTEM` → 配置 `instructions` 文件 → 角色 `system` → 选中技能正文。
- 技能：读取 `~/.agents/skills/*/SKILL.md`（列表 `GET /v1/skills`，保存 `POST /v1/skills`）；选中技能的正文注入本轮 instructions，不做模型可调技能工具。
- 文件：`GET /v1/files` / `GET /v1/files/list` / `POST /v1/files` / `POST /v1/files/bytes` 读写当前 location 内的文件，统一经 `resolveWithin` 防越界；附件上传也走这里。
- 存为技能：弹窗把当前轮次 `transcript` 发给 `POST /v1/generate`（`stream: true` + `skill: 'create-skill'`），`useCompletion` 流式回填名称并展示全文，结束后 `parseSkill` 写回 name/description/body；`skill` 从 `builtin-skills/<id>.md` 读取并拼进 system，未知 id 返回 400。非流式 `/v1/generate` 仍返回 `{ text }`。
- 工作区：id = `realpath(location)`。左栏 `useWorkspaces` 维护本地 `knownWorkspaces`，展开/切换用 `session.list({ location })` 懒加载；添加目录先调 `GET /v1/locations/resolve` 归一化。跨工作区点会话会把 `conn.directory` 换成会话的 `location`，并通过 store 的 `pending` 告诉 `useLaneSession` 打开哪一条（或新建）。
- 轨迹：assistant `metadata.steps`（耗时、tokens、cost、finish、firstToken）随流写回；`useTrajectory` 用 `session.messages` 独立分页，`laneBlocks.toSessionMessageInfo` 做适配；上下文面板只显示标签（`metadata.context`），不存指令全文。
- 压缩：发送前按字符估算 tokens，超过 `context - max(16k, 15%)` 自动摘要；保留最近 6 条，摘要写成 `role: system` + `metadata.kind: 'compaction'`。上游超长错误再压缩重试一次；摘要失败退化为机械截断。
- 自定义模型：读写都走内核 `GET /v1/config` 与 `PUT/PATCH/DELETE /v1/config/models/:providerID/:modelID`，写入内核的全局配置（桌面端 app 数据目录的 `lane.json`，手动内核是 `LANE_CONFIG`）；浏览器版也写这份全局配置，不再退回项目配置。自定义模型统一 `package: 'openai-compatible'`，API Key 明文写 `settings.apiKey`。
- 身份指令：每次打开项目都调 `POST /v1/config/identity` 兜底——内核在全局配置同目录写 `lane-identity.md`（不存在才写），并把绝对路径追加进全局 `lane.json` 的 `instructions`，跨项目生效；文件已存在不覆盖。
- 手机同步：`packages/protocol` 定义事件名、`PhoneMessage` 和限额；web 端 `core/lib/socket.ts` / `phone.ts` 发送，mobile 端 `lib/phoneSession.ts` 接收并常驻连接，server 只做房间转发与校验。手机提交的表单答案回传后，由桌面端调内核的 `forms/:id/reply`。局域网直连的手机额外用 `presence: true` 的中继连接上报在线状态，监控页 `/api/connections` 才能看到全部设备。
- 手机直连：桌面配对时由 `apps/desktop/src/phoneLan.ts` 起一个局域网 Socket.IO 端点（token 鉴权、只转发同一连接码）；二维码里带 `lan` 候选和 `token`，手机端先探测直连、失败或断线回退中继。浏览器版没有 `appBridge`，只走中继。连接生命周期挂在 `phoneSession`，在手机/监控页之间切换不会重新握手。
- 配对码：中继在内存里保存 2 小时并返回 `expiresAt`；桌面端 `core/lib/phone.ts` 用它判断二维码是否还有效。

### Node 能力（IPC）

渲染进程拿不到 Node，新增能力固定走四步：

1. `apps/desktop/src/ipc/<name>.ts` 里 `ipcMain.handle('xx:yy', ...)`。
2. 在 `apps/desktop/src/ipc/index.ts` 的 `registerIpc()` 注册。
3. `apps/desktop/src/preload.cts` 通过 `contextBridge` 暴露到 `window.appBridge`。
4. `apps/web/src/core/lib/bridge.ts` 补类型。

浏览器里 `window.appBridge` 是 `undefined`，使用前必须判断。IPC 只保留浏览器拿不到的桌面例外：`service:local`（内嵌内核地址/token）、`dialog:selectDirectory`、`shell:openPath`、`lan:*`（手机局域网直连）。文件、配置、技能、应用信息一律走内核 `/v1` 接口，不再新增对应 IPC。

### 样式与主题

- Tailwind CSS v4（`@tailwindcss/vite`），`apps/web/src/core/styles.css` 用 `@source '../'` 扫描源码。新代码优先写工具类；覆盖 antd 内置样式时用 `!`（例如 `text-xs!`）。
- 需要伪元素/渐变这类工具类不好表达的样式用 `styled-components`（目前只有 `SaveSkillModal` 的「用 AI 重写」按钮）。
- 页面骨架颜色走 CSS 变量（`--bg`、`--panel`、`--line`、`--muted` 等），写法如 `text-(--muted)`；暗/亮主题通过 `:root[data-theme]` 切换。
- antd / antdX 组件的颜色和字体走 `apps/web/src/core/lib/theme.ts` 的 token（`darkTheme` / `lightTheme`），两套主题必须同步改。
- 跨目录 import 用 `@core/*`、`@web/*`、`@assets/*`、`@lane/lane-protocol`、`@lane/lane-client`、`@lane/kernel`；新增别名时 `apps/web/vite.config.ts`、`apps/web/tsconfig.json` 和根 `vitest.config.ts` 要一起改。
- `apps/mobile` 用 Radix UI + TanStack Start，样式在 `apps/mobile/src/styles.css`，和桌面端的 antd 体系互不共享。

## Conventions

- 注释和 UI 文案用中文；代码由 Prettier 格式化（单引号、100 列、ES5 trailing comma）。
- 新弹窗/表单/状态用 antd，消息流、输入框、推理链用 `@ant-design/x`（`Bubble.List`、`Sender`、`ThoughtChain`）。
- 内置资源在开发/打包两种路径不同（`app.getAppPath()` vs `process.resourcesPath`），新增资源时参照 `apps/desktop/src/skill.ts`、`apps/desktop/src/service.ts` 的写法。
- 协议分两层：`packages/lane-protocol` 是内核↔渲染端协议，改完同步 `apps/web` / `apps/desktop` 的类型；`packages/protocol` 是手机同步协议，改完同步 `apps/server/src/server.js`（server 不引共享包）。
- 旧 OpenCode 的路径、配置和 API 不要复活；新代码一律用 `lane.json`、`lane.db`、`~/.agents/skills`。

## Known limits

- 后台多会话只在渲染进程内存：刷新页面、重启应用或内核重启会中断所有后台流，运行态和「待审批/待表单」标记不会恢复；重新打开会话只能看到已落库的内容。
- 运行态标记只覆盖本窗口创建/打开过的会话；手机或另一个客户端发起的会话看不到运行中/待审批/待表单，也没有 `/v1/runs` 之类的接口。
- 手机同步和伙伴动画仍只跟随当前可见会话；后台会话的审批和表单只能在桌面端处理。
- 按会话的模型/权限/角色不持久化，应用重启后从全局默认重新初始化；空闲会话超过约 20 个会按 LRU 驱逐，切回需要重新拉第一页。
- 单轮默认不限制模型 step 数；角色配置 `steps` 后达到上限会停止并写一条 system notice，用户输入「继续」可接着处理。
- 会话消息首屏 200 条，更早的消息按 cursor 分页；正文没有虚拟化，加载多页后 DOM 会持续增长。
- 轨迹只有消息级 `created` 和 step 级时间，没有逐 part 时间；上下文面板只有标签；切回对话再进轨迹会重新拉第一页；没有图片灯箱。
- 压缩只有自动阈值和上游超长重试；没有手动 `/compact`、后台预计算或按 token 精确保留窗口。
- 技能只读 `~/.agents/skills`；旧 `~/.config/opencode/skills` 的自定义技能不会自动迁移，项目级技能目录不再读取。
- 旧 `opencode.db` / `opencode.json` 不导入也不读取；`lane.db` 从空库开始，供应商和角色要在 `lane.json` 重新填。
- 审批默认单次允许/拒绝，权限弹窗可切到完全权限；手机端不能审批 write/bash。挂起审批和表单只存在内存，服务重启后丢失。
- 运行中追问只在 step 边界生效：模型单步输出、工具执行和审批等待期间不会立即打断，等该 step 结束后的下一步才注入；本轮提前结束时未送达的追问由渲染端补发为普通消息。
- 附件在发送时由 `useAttachments.commit()` 写入工作区根目录（同名自动加序号，单文件上限 100MB）。上传走分片接口：`POST /v1/files/uploads` 建任务，`/chunks` 每片 4MB base64（避免单次请求体过大），`/complete` 临时文件原子落到工作区；文件名清单作为 user 消息的第一个 text part（`providerMetadata.lane.kind = 'files'`，界面隐藏）放在正文首行给模型看，`metadata.files` 渲染成消息顶部的文件标签。
- 没有 git 根归并：同一仓库的父子目录会显示为两个工作区；工作区重命名只存本地 localStorage，不跨设备同步。
- 浏览器版必须手动启动内核并填 token；`packages/kernel/src/host/main.ts` 的 CORS 写死 `http://localhost:5173` / `http://127.0.0.1:5173`，部署到公网域名需要改 CORS 或用同源反向代理。
- 中继 `apps/server` 的连接码保存在内存，2 小时过期，服务重启后失效；`packages/protocol` 与 server 的事件名/限额两份定义必须一起改。
- `node:sqlite` 需要较新的 Node（22.5+，部分 22.x 仍需 `--experimental-sqlite`）；Electron 自带运行时已满足。
- 部署脚本：`apps/mobile/upload.sh` 上传源码 + `dist` 到 `/opt/lane-serve/web`；`apps/server/upload.sh` 上传源码到 `/opt/lane-serve/server`，服务器上仍用 `npm ci` + `pm2 restart lane-serve-api`。
- Vercel 部署两个独立项目：Root Directory 分别设 `apps/welcome`（TanStack Start，Nitro）和 `apps/web`（Vite 静态站，`apps/web/vercel.json` 固定框架和 `dist` 输出）；两边构建命令都是 `bun run build`，Vercel 会在仓库根安装 workspace 依赖。
- 根目录 ESLint 覆盖 `apps/web`、`apps/desktop`、`packages/*`；`apps/mobile`、`apps/server` 未纳入，`apps/welcome` 用自己的配置。`bun run test` 不是 `bun test`。

## Agent skills

### Issue tracker

Issues and specs live as markdown files under `.scratch/<feature>/`. See `docs/agents/issue-tracker.md`.

### Domain docs

Single-context: root `GLOSSARY.md` + `docs/adr/`. See `docs/agents/domain.md`.
