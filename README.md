# Lane

AI agent 的桌面端 / Web / 手机联动套件。agent 内核是 Lane 自己实现的（AI SDK + SQLite + Express），桌面端由 Electron 在本地内嵌启动，不再依赖 OpenCode；浏览器版连接手动启动的 Lane 内核。仓库里同时有产品官网。

仓库：<https://github.com/duandun/lane-agent>

bun workspaces monorepo：

- `apps/web` — 桌面端渲染界面（Vite + React，也可直接当浏览器版）
- `apps/desktop` — Electron 主进程、打包脚本和内置资源
- `apps/mobile` — 手机 Web（TanStack Start，扫码后使用的页面）
- `apps/server` — 手机连接用的 Express + Socket.IO 中继服务（6060）
- `apps/welcome` — 产品官网（TanStack Start SSR + Nitro，部署到 Vercel）
- `packages/kernel` — Lane 内核：agent 循环、工具、权限、SQLite 存储、模型/角色/技能、压缩、表单、联网搜索
- `packages/lane-protocol` — 渲染端与内核共享的 v1 协议（zod + AI SDK `UIMessage`；DTO 在 `src/api/` 按 config / files / skills / info 分组）
- `packages/lane-client` — 渲染端用的 v1 HTTP 客户端（`createLaneClient`），web 与 e2e 测试共用
- `packages/protocol` — web / mobile / desktop 共享的手机同步协议

```
桌面端渲染 (React)
   │  LaneClient + useChat，HTTP + Bearer token
   ▼
Lane 内核（Electron utilityProcess 内嵌）
   ├─ ToolLoopAgent + read/write/edit/bash/grep/glob/question/web_search
   ├─ 权限审批（read-only / workspace / full）
   ├─ SQLite：会话、消息、step 元数据
   └─ lane.json：供应商、模型、角色、指令

浏览器版 (React) ── 同样的 LaneClient ──► 手动启动的 Lane 内核
```

## 从旧版本升级

旧 OpenCode 的会话、供应商/角色配置和技能目录不会自动迁移：

- 旧 `opencode.db` 不导入，`lane.db` 从空库开始。
- 旧 `opencode.json` / `opencode-embedded/opencode.json` 不读取，供应商和角色要在 `lane.json` 里重新填。
- 旧 `~/.config/opencode/skills` 里的自定义技能需要手动移到 `~/.agents/skills`。

## 功能

- **聊天**：AI SDK UI message stream 增量出字，推理过程和工具调用折叠成「已处理」，write / edit / bash 按权限模式弹授权，`question` 工具弹结构化表单，支持停止和重新生成。
- **会话历史**：SQLite 持久化，左侧按工作区（canonical 目录）分组，展开可切换、新建、重命名和删除会话；工作区可添加、重命名、在文件夹中展示；窄屏收进抽屉。
- **模型与角色**：模型下拉显示状态点、模型名、provider ID、自定义标记和推理强度；自定义 OpenAI 兼容模型可以定义任意多个，写入内核全局 `lane.json`，所有项目共用。角色从合并后的 `agents` 读取、始终写项目 `.lane/lane.json`，内置五个默认角色模板在首次连接目录时写入项目配置。
- **权限模式**：输入框左侧可切「仅可查看 / 工作区内修改 / 完全权限」。审批弹窗可单次允许/拒绝，也可一键切到完全权限，让后续工具调用不再询问。
- **技能**：输入框可挑选 skill 注入本轮；当前轮次的操作可提取成 `SKILL.md` 草稿，保存到 `~/.agents/skills`。「用 AI 重写」走内核 `/v1/generate` 的流式接口，按内置 `create-skill` 规范生成：边流边回填名称，结束后解析回名称/描述/正文。
- **文件改动卡片**：`edit` / `write` 工具会在对话里展开成 git 风格的 diff——文件名、`+N −N`、词级高亮的增删行；diff 用 jsdiff 计算。
- **对话轨迹**：header 可切到「轨迹」，按轮次和步骤查看思考、工具与回复；轨迹带按输入/模型/工具分层，点色块可定位记录；支持搜索、折叠、详细模式（耗时、TTFT、token、成本）和完整输入输出检查器。上下文面板只显示标签，不存指令全文。
- **上下文压缩**：接近模型上下文上限时自动摘要旧历史，保留最近 6 条；上游返回超长错误时压缩后重试一次。
- **联网搜索**：内置 `web_search`。配 `exaApiKey` / `EXA_API_KEY` 走 Exa；模型属于官方 `api.deepseek.com` provider 时改用 DeepSeek 独立 Search API（按次计费）；都没有时走 Exa 匿名免费层（有限流）。
- **手机联动**：桌面端点「手机连接」生成 6 位连接码和二维码，手机扫码后可以收发消息、回答 `question` 表单，对话快照实时同步。同一局域网优先直连，否则回退中继；在手机页和监控页之间切换不会重新连接。监控页会列出中继连接，局域网直连设备通过 presence 上报后也会出现，表格固定列宽、可横向滚动查看全部列。
- **智能伙伴**：可拖拽的小鹰 / 小猫，按 agent 状态（思考、说话、执行、等待、报错）播放不同动画，顶栏可切换。
- **主题**：跟随系统 / 浅色 / 深色。
- **持久化**：主题、伙伴、模型偏好、权限模式、已知工作区和连接目录存在 zustand store 的 `lane.store`；自定义模型/角色由内核写入 `lane.json`。桌面端的服务地址和 token 每次启动重新下发，不落盘。

## 启动

### 桌面端（推荐）

Electron 会自动启动内嵌内核，不需要另开服务：

```bash
bun install
bun run electron:dev     # Vite + Electron，热更新
# 或
bun run electron:start   # 构建后用 Electron 打开（离线）
```

首次打开连接页会自动填好服务地址和 token，选一个项目目录即可。

### 浏览器版

内核需要手动启动：

```bash
bun run build:main
node dist/kernel.mjs
# 终端会打印 http://127.0.0.1:PORT 和 token
```

另开终端起前端：

```bash
bun install
bun dev
```

打开 http://localhost:5173 ，填：

| 字段       | 值                                               |
| ---------- | ------------------------------------------------ |
| 服务地址   | 内核日志里的 `http://127.0.0.1:PORT`             |
| 访问 token | 内核日志里的 `token: ...`                        |
| 项目目录   | 浏览器版不可改，留空表示使用内核启动时的工作目录 |

手动内核默认：

- 数据目录 `~/.local/share/lane`（`lane.db`）
- 配置 `~/.config/lane/lane.json`
- 默认工作区是启动 `node dist/kernel.mjs` 时的当前目录

可用环境变量覆盖：

```bash
LANE_CONFIG=~/.config/lane/lane.json
LANE_DATA_DIR=~/.local/share/lane
EXA_API_KEY=...          # 可选，联网搜索
node dist/kernel.mjs
```

手机端与中继服务（本地联调时另开终端）：

```bash
bun run dev:server   # apps/server，http://localhost:6060
bun run dev:mobile   # apps/mobile，http://localhost:3000
```

官网（另开终端）：

```bash
bun run dev:welcome  # apps/welcome，http://localhost:3001
```

> 手动内核的 CORS 在 `packages/kernel/src/host/main.ts` 里写死了 `http://localhost:5173` 和 `http://127.0.0.1:5173`。换端口或部署到公网域名时，需要改这里的 `cors` 或加同源反向代理。

## 配置

### `lane.json`

内核读取两层配置并合并：全局配置 → 项目 `<工作区>/.lane/lane.json`（项目覆盖标量和同名条目）。`providers.models`、`agents` 按 key 深度合并，`instructions` 全局在前、项目在后。

```json
{
  "providers": {
    "custom-deepseek": {
      "name": "Custom DeepSeek",
      "package": "openai-compatible",
      "env": ["CUSTOM_DEEPSEEK_API_KEY"],
      "settings": {
        "baseURL": "https://api.deepseek.com/v1",
        "apiKey": "sk-..."
      },
      "models": {
        "deepseek-chat": {
          "name": "deepseek-chat",
          "modelID": "deepseek-chat",
          "capabilities": { "input": ["text"] },
          "limit": { "context": 128000, "output": 32000 },
          "cost": { "input": 0, "output": 0 },
          "reasoningEffort": "high"
        }
      }
    }
  },
  "agents": {
    "code-reviewer": {
      "mode": "primary",
      "description": "审查改动，只挑关键问题",
      "system": "你是资深代码审查员……",
      "model": "custom-deepseek/deepseek-chat"
    }
  },
  "model": "custom-deepseek/deepseek-chat",
  "default_agent": "code-reviewer",
  "instructions": ["lane-identity.md"],
  "exaApiKey": "exa-..."
}
```

- 只接受 OpenAI 兼容供应商：`package` / `npm` 含 `openai-compatible`，或没写 `package`。`baseURL` 和 `apiKey` 缺一不可。
- `apiKey` 依次取 `settings.apiKey` → `options.apiKey` → `env` 里第一个有值的环境变量。
- `models` 的 key 是目录里的模型 id；`modelID` 是真正传给上游的 id，不写时两者相同。
- 模型元数据优先级：模型配置里的 `name` / `capabilities` / `limit` / `cost` → 内置静态表 → 保守默认（text only、200k context、output 50k、cost 0）。
- `agents` 里 `mode: "subagent"` 和 `hidden: true` 的角色不会出现在列表；`model` 支持 `"provider/model"` 字符串或 `{ "providerID": "...", "model": "..." }`。
- `instructions` 里的相对路径按声明它的配置文件所在目录解析（项目配置里就是 `<项目>/.lane/`），绝对路径原样。
- API Key 以明文写进配置文件（没有系统凭据库依赖）。
- 内核每次请求都重新读配置，改完保存立即生效，不需要重启或 reload。

### 配置文件在哪

自定义模型和身份指令写入内核的全局配置目录：桌面端是 app 数据目录（Electron `app.getPath('userData')`，目录名取 package `name`），手动启动的内核由 `LANE_CONFIG` 指定（默认 `~/.config/lane/lane.json`）。浏览器版也写这份全局配置，不再退回项目目录；自定义角色则始终写项目的 `.lane/lane.json`。读写都走内核接口（`/v1/config`、`/v1/config/models/:providerID/:modelID`、`/v1/config/agents/:id`），页面不需要 Node IPC：

| 内容                     | macOS                                                       | Windows                                     |
| ------------------------ | ----------------------------------------------------------- | ------------------------------------------- |
| 自定义模型配置（含 Key） | `~/Library/Application Support/lane-desktop/lane/lane.json` | `%APPDATA%\lane-desktop\lane\lane.json`     |
| 内嵌内核数据库           | 同目录 `lane.db`                                            | 同目录 `lane.db`                            |
| Lane 身份指令（全局）    | 同目录 `lane-identity.md`                                   | 同目录 `lane-identity.md`                   |
| 手动内核全局配置         | `~/.config/lane/lane.json`（`LANE_CONFIG` 可覆盖）          | `C:\Users\<用户>\.config\lane\lane.json`    |
| 手动内核数据             | `~/.local/share/lane/lane.db`（`LANE_DATA_DIR` 可覆盖）     | `C:\Users\<用户>\.local\share\lane\lane.db` |
| Skill 安装目录           | `~/.agents/skills`                                          | `C:\Users\<用户>\.agents\skills`            |
| 项目级                   | `<项目>/.lane/lane.json`、`<项目>/.lane/lane-identity.md`   | 同左                                        |

Windows 免安装版（portable）会把整个数据目录指到 exe 同级的 `lane-agent-data\`，上表前三行随之变成 `<exe 目录>\lane-agent-data\lane\lane.json` 和 `...\lane.db`，localStorage 也在 `<exe 目录>\lane-agent-data\` 下；全局配置、skill 和项目级文件仍在用户目录 / 项目里。

## Electron 桌面壳

```bash
bun run electron:dev      # Vite + Electron 窗口，热更新
bun run electron:start    # 构建 dist 后用 Electron 打开（离线）
bun run electron:package      # 构建并打包 dist，产物在 apps/desktop/release/
bun run electron:package:linux  # 同上，出 Linux x64 AppImage
bun run electron:package:linux:arm64  # 同上，出 Linux arm64 AppImage（UOS/鲲鹏/飞腾等）
bun run electron:package:win  # 同上，出 Windows x64 安装包（macOS 上可直接交叉构建）
bun run electron:package:win:portable  # 同上，出 Windows x64 免安装版
```

产物按平台命名（`artifactName: lane-agent-${os}.${ext}`）：macOS 是 `apps/desktop/release/lane-agent-mac.dmg` + `lane-agent-mac.zip`，Windows 是 NSIS 安装包 `lane-agent-win.exe`，Linux 是 `lane-agent-linux-x64.AppImage` / `lane-agent-linux-arm64.AppImage`，Windows 免安装版单独叫 `lane-agent-win-portable.exe`。安装包都未签名，首次运行会被 SmartScreen / Gatekeeper 拦一下（Windows 更多信息 → 仍要运行；macOS 右键 → 打开）。

安装包里只保留 `zh-CN` / `en-US` 两个 Electron locale（`build.electronLanguages`）：Windows / Linux 的 `locales/*.pak` 从 55 个（未压缩约 49 MB）降到 2 个，macOS 的 `.lproj` 也只留 `en` / `zh_CN`。界面文案本身只有中文，英文 locale 是给 Electron 自身菜单和系统对话框用的；需要繁体再加 `zh-TW`。

免安装版把配置和数据库放在 exe 同级的 `lane-agent-data\` 目录（启动时用 `attrib +h` 设为隐藏），拷走 exe 和 `lane-agent-data\` 就能带走全部状态；`lane-agent-data\` 放在只读位置（如 Program Files、网络盘）时会启动失败。

主进程用 TypeScript（`apps/desktop/src/*.ts`），`electron:*` 脚本会先清理并编译到 `apps/desktop/dist-electron/` 再启动或打包；该目录不进 git。只编译主进程和内核宿主用 `bun run build:app`。

本地内核由 `packages/kernel` 提供：`apps/desktop` 的 `build` 用 `bun build` 把 `packages/kernel/src/host/embedded-host.ts` 打成 `dist-electron/lane-host.mjs`，主进程通过 `utilityProcess` 启动它。内核监听 `127.0.0.1` 的随机端口，每次启动签发新 Bearer token，渲染端通过 `service:local` IPC 拿到 `{ url, token }`。agent 因此在本机执行，agent-desktop skill 和 CLI 都能直接用。

生产环境把 dist 打进安装包，Electron 用固定的本地 HTTP 服务（`http://localhost:5173`）加载它，因为 Lane 内核按 Origin 放行 CORS，固定 origin 才能一次配好。5173 被占用时静态服务会直接报错（不退回随机端口）。浏览器版连接页会提示手动启动内核的命令。

连接页的项目目录在桌面端可以点「选择」打开系统文件夹选择器，也可以手动输入；Web 端不可修改。

打包脚本里写死了 npmmirror 的 Electron 下载镜像；网络能直连 GitHub 的话删掉那两个环境变量即可。

## 部署到 Vercel（官网 + 桌面端 Web）

`apps/welcome`（SSR）和 `apps/web`（静态 SPA）是两个独立的 Vercel 项目，导入同一个仓库，分别设置 Root Directory。

| 设置项           | 官网项目                                  | 桌面端 Web 项目                   |
| ---------------- | ----------------------------------------- | --------------------------------- |
| Root Directory   | `apps/welcome`                            | `apps/web`                        |
| Framework Preset | TanStack Start（`vercel.json` 已指定）    | Vite（自动识别）                  |
| Install Command  | 留空（Vercel 在仓库根执行 `bun install`） | 留空                              |
| Build Command    | `bun run build`                           | `bun run build`                   |
| Output Directory | Nitro 自动（`.output`）                   | `dist`                            |
| 环境变量         | `VITE_BAIDU_TONGJI_ID`                    | 无（服务地址和 token 在连接页填） |

步骤：

1. Vercel → Add New Project → 导入本仓库，Root Directory 设为 `apps/welcome`，按上表配置。
2. 再 Add New Project 一次，导入本仓库，Root Directory 设为 `apps/web`。
3. 分别绑定域名，并确认 Project Settings 里的 “Include source files outside of the Root Directory in the Build Step” 已勾选（否则根 `package.json`、`bun.lock`、`packages/lane-protocol` 不会进入构建）。
4. 线上页面要连你的内核时，内核必须显式放行该页面 origin。当前手动内核的 CORS 写在 `packages/kernel/src/host/main.ts`，只允许 `localhost:5173`；部署公网 Web 前把它改成你的域名，或用同源反向代理。
5. `apps/web` 没有 URL 路由，不需要 SPA rewrite。

## 手机端与中继服务

- `apps/server`：Express + Socket.IO，负责生成 6 位配对码、按连接码划分房间、转发消息、快照和表单答案；连接码在内存里保存 2 小时并返回 `expiresAt`，配对/广播有简单限流。`phone join` 支持 `presence: true`：只记录在线状态、不进房间，让局域网直连设备也能出现在监控页。
- `apps/desktop`：配对期间在 Electron 主进程里额外开一个只监听局域网的 Socket.IO 端点（一次性 token 鉴权），二维码里带上网卡候选地址；手机优先直连，超时或断线后回退中继。浏览器版没有这个能力，只走中继。
- `apps/mobile`：扫码后打开的手机页面，先逐个尝试局域网候选，失败再连服务器。连接状态放在 `src/lib/phoneSession.ts` 的模块级单例里，切到监控页再回来不会重新握手；手机页固定一屏，只有消息区滚动；监控页轮询 `/api/connections`，表格固定列宽、横向滚动。

本地联调：

```bash
bun run dev:server   # 6060
bun run dev:mobile   # 3000，开发服务器把 /api、/socket.io 代理到 6060
```

部署到 VPS（默认 `root@59.110.25.186`，可用 `-- user@host` 覆盖）：

```bash
bun run upload:mobile   # 上传 apps/mobile 源码 + dist 到 /opt/lane-serve/web
bun run upload:server   # 上传 apps/server 源码到 /opt/lane-serve/server
ssh root@59.110.25.186 'cd /opt/lane-serve/server && npm ci && pm2 restart lane-serve-api'
```

nginx 需要：

- `root /opt/lane-serve/web/dist/client`，`location / { try_files $uri /_shell.html; }`；`_shell.html` 不缓存，`/assets/` 可长缓存。
- `/api/` 与 `/socket.io/` 反代到 `127.0.0.1:6060`，Socket.IO 要带 `Upgrade` / `Connection: upgrade` 头。
- 开 gzip，并把 `X-Forwarded-For` 传给服务端，限流才会按真实客户端 IP 生效。

## Node 通道

渲染进程不直接拿 Node。文件、配置、技能和应用信息都走内核 `/v1` 接口，IPC 只保留浏览器拿不到的桌面例外：

1. `apps/desktop/src/ipc/*.ts` 用 `ipcMain.handle('service:local' | 'dialog:selectDirectory' | 'shell:openPath' | 'lan:*', ...)` 注册，新增例外时加一个文件并在 `ipc/index.ts` 里注册。
2. `apps/desktop/src/preload.cts` 在 `contextBridge` 里把对应方法暴露到 `window.appBridge`（编译为 `preload.cjs`）。
3. `apps/web/src/core/lib/bridge.ts` 补类型；浏览器里 `window.appBridge` 是 `undefined`，用之前先判断。

目前提供：

- `localService()`：返回内嵌内核的 `{ url, token }`；连接页用它预填服务地址和 token。
- `selectDirectory()` / `openPath(path)`：系统文件夹选择器和文件管理器打开路径。
- `lan.start()` / `lan.setCode(code)` / `lan.stop()`：手机局域网直连端点。

附件写入走内核 `POST /v1/files/bytes`，路径由内核 `resolveWithin` 限制在工作目录内；`useAttachments` 仍在代码里，但聊天输入框还没有附件入口。打包时 `apps/desktop/scripts/bundle-runtime.mjs` 会把 agent-desktop 复制到 `apps/desktop/.npm-bundle/`，再由 electron-builder 作为 extraResources 带进安装包；`scripts/prune-runtime.mjs` 在打完包后只保留当前平台/架构的二进制。

## agent-desktop

应用内置 agent-desktop CLI 和 skill，用户不需要预装：

- 启动时把当前平台的二进制、helper 和 skill 安装到 `~/.agents/skills/agent-desktop/`，带 `.installed` 标记；升级时自动重装，不覆盖用户自己放的同名 skill。
- Lane 内核每次请求都会重新扫描技能目录，安装后刷新技能列表即可，不需要重启内核。
- skill 里的命令已替换成安装后的绝对路径（`bin/agent-desktop`），不依赖 PATH；`references/` 和 CLI 的 `skills get` 都可用。
- 真正操作 GUI 的是运行 Lane 内核的进程，macOS 上要给那个终端/应用授予辅助功能、屏幕录制权限；用 `agent-desktop status` 查看。
- 桌面端启动的是本地内核，所以 skill 和 agent-desktop CLI 天然在同一台机器；Web 端连远程内核时，skill 仍需另外部署到服务器上。

## 四个容易踩的坑

**1. 内核用的是 Bearer token，不是用户名密码**

手动内核启动时会打印 `token: ...`，连接页把它填进「访问 token」。缺失、错误或过期一律 401。桌面端由主进程自动下发，不用手填。

**2. CORS 必须显式放行前端 origin**

Lane 内核默认只允许 `http://localhost:5173` 和 `http://127.0.0.1:5173`。换 Vite 端口、用局域网访问或部署线上域名时，必须在 `packages/kernel/src/host/main.ts` 的 `cors` 里放行对应 origin（协议 + 主机 + 端口，不带路径和尾斜杠），或者用同源反向代理。

**3. 权限审批默认是单次的，可切到完全权限**

输入框左侧的模式按每次 `/v1/chat` 请求发送：`read-only` 下 write / edit / bash 都要审批，`workspace` 下 write / edit 免审批、bash 仍审批，`full` 下全部免审批。AI SDK 的审批结果是布尔值，所以弹窗提供「允许本次」和「拒绝」；另有「切换完全权限」按钮，会批准本次并让后续工具调用不再询问。手机端不能审批 write/bash。

**4. 自定义模型必须写进 `lane.json`，且供应商要 OpenAI 兼容**

内核只接受 `package` / `npm` 含 `openai-compatible`（或未写 `package`）且同时有 `baseURL` 和 `apiKey` 的供应商。写到别的文件名或换成不兼容的 package 不会报错，但 `/v1/models` 里没有这个模型，前端自然看不到。改完保存即可生效，不需要重启。

## 代码结构

```
apps/
  web/                 桌面端渲染界面
    src/core/            组件 / hooks / lib / styles.css
      components/
        Messages.tsx       消息流 + 活动折叠 + diff 卡片
        FileChange.tsx     文件改动 diff 卡片
        ModelPicker.tsx    模型下拉 + 推理强度 + 自定义模型
        AgentPicker.tsx    角色选择与自定义角色
        SkillPicker.tsx    输入框左下角的 skill 选择
        PermissionModal.tsx / QuestionPrompt.tsx  授权与问题表单
        SaveSkillModal.tsx 存为技能 / AI 重写
        TrajectoryView.tsx / TrajectoryBand.tsx / TrajectoryInspector.tsx  轨迹视图
        companion/         小鹰 / 小猫 SVG、拖拽外壳和 companion.css
      hooks/
        useLaneSession.ts  会话、打开/分页、发送/停止/重新生成、审批与表单
        useLaneChat.ts     useChat + DefaultChatTransport 封装
        useWorkspaces.ts   本地已知工作区 + 按 location 懒加载会话
        useTrajectory.ts   轨迹消息快照与分页
        usePhoneSync.ts    手机快照、忙碌状态与表单同步
        useAttachments.tsx 附件写入工作目录（当前未接线）
      lib/
        client.ts          makeClient + LaneClient（@lane/lane-client）
        laneConfig.ts      角色模板/身份指令/角色写入的内核接口封装
        laneBlocks.ts      UIMessage → Block / StepInfo / LaneForm 投影
        blocks.ts          Block 类型与旧投影工具
        sessionBootstrap.ts 打开工作区时的 pending / 最近会话逻辑
        workspaces.ts      工作区与分页合并
        store.ts           zustand store（连接 / 主题 / 伙伴 / 权限 / 模型，persist 到 lane.store）
        socket.ts / phone.ts  手机配对、中继与局域网直连
        diff.ts            jsdiff 包装 + 工具输入解析
        trajectory.ts      轨迹纯投影
        bridge.ts          window.appBridge 类型
    src/web/              页面入口
      index.html           页面入口（首屏主题引导）
      main.tsx             React 挂载
      App.tsx              连接态切换
      Connect.tsx          连接页（token / 服务地址 / 项目目录）
      Chat.tsx             聊天页（antdX Bubble.List / Sender / 模型与角色选择）
    src/assets/            favicon、Lane 图标
    vite.config.ts         5173，输出 dist/
    tsconfig.json
  desktop/             Electron 端（TypeScript，编译到 dist-electron）
    src/
      main.ts              主进程：本地静态服务 + 打开窗口
      service.ts           内嵌内核的数据目录与 CORS
      embedded.ts          utilityProcess 管理（启动 / 停止 / 重启）
      phoneLan.ts          手机局域网 Socket.IO 端点
      ipc/                 桌面例外：local / dialog / shell / lan（文件/配置/技能走内核接口）
      preload.cts          contextBridge 暴露给渲染进程（编译为 preload.cjs）
      skill.ts             把内置 agent-desktop CLI + skill 装到 ~/.agents/skills
    assets/
      icon.png             打包图标
      agent-desktop-skill/ 内置的 agent-desktop SKILL.md 和 references
    scripts/
      bundle-runtime.mjs     把 agent-desktop 复制到 .npm-bundle
      prune-runtime.mjs      afterPack 时裁掉非当前平台的二进制
      embedded.check.mjs     内嵌内核集成检查
      phone-lan.check.ts     手机局域网端点检查
    dist/、dist-electron/  构建产物（不提交）
  mobile/              手机 Web（原 lane-serve/web，TanStack Start SPA）
    src/lib/phoneSession.ts  常驻连接单例（LAN / 中继 / presence + 消息状态）
    src/routes/phone.tsx     手机对话页（固定一屏）
    src/routes/index.tsx     连接监控页（固定列宽表格）
  server/              中继服务（原 lane-serve/server，Express + Socket.IO）
  welcome/             产品官网（TanStack Start SSR + Nitro，Vercel 部署）
packages/
  kernel/              Lane 内核
    src/
      server.ts          Express app 与 /v1 路由
      agent.ts           ToolLoopAgent、SYSTEM、权限、step、压缩
      tools.ts           read/write/edit/bash/grep/glob
      db.ts              node:sqlite 会话与消息存储
      config.ts          global + project lane.json 合并
      models.ts          模型目录与 OpenAI 兼容 provider
      agents.ts / skills.ts / compaction.ts / forms.ts / websearch.ts / builtinSkills.ts
      builtin-skills/    内置技能正文（create-skill 等，构建时复制到产物旁）
      auth.ts / locations.ts
      embedded-host.ts   utilityProcess 宿主 / 启动器
      main.ts            手动 CLI
    test/
  lane-protocol/       渲染端 ↔ 内核协议（zod + AI SDK UIMessage）
    src/api/           config / files / skills / info 的请求与响应 DTO
  lane-client/         v1 HTTP 客户端（createLaneClient），web 与 e2e 共用
  protocol/            手机同步协议（事件名、PhoneMessage、限额）
```

桌面端渲染界面和 Electron 共用 `apps/web/src/core`；Electron 加载的是 `apps/web` 构建出来的 `dist`（打包时拷到 `apps/desktop/dist`）。跨目录引用用 `@core/*`、`@lane/lane-protocol`、`@lane/lane-client` 等别名，Vite 的 `resolve.alias`、tsconfig 的 `paths` 和根 vitest 配置要一起改。

样式用 Tailwind CSS v4（`@tailwindcss/vite`）。`apps/web/src/core/styles.css` 放主题变量、antd 覆盖和页面骨架；智能伙伴的样式在 `apps/web/src/core/components/companion/companion.css`。新组件优先写工具类，覆盖 antd 内置样式时用 `!`。

聊天流以 AI SDK 的 `UIMessage` 为唯一数据源：`useChat` 消费 `/v1/chat` 的 UI message stream，用户消息、assistant 文本/推理/工具 part、审批状态和表单状态都在 messages 里；服务端把 steps、output、error、compaction 写进 message metadata。`blocksFromUIMessages` 再投影成对话气泡和轨迹需要的 `Block[]`。

## UI 组件

前端用 Ant Design + Ant Design X 组装：

- `Bubble.List`：消息流。`user` / `ai` / `activity`（思考与工具折叠）/ `change`（文件改动卡片）/ `system` 五种 role。
- `Activity` + `DisclosureRow`：一次运行里的推理和工具调用，运行中自动展开，结束后收起。
- `FileChange`：文件改动的 diff 卡片，词级高亮 + 单侧整行着色。
- `Sender`：输入框，回车发送、Shift+回车换行，运行中变成停止按钮；↑ / ↓ 浏览发送历史。
- `ModelPicker`：模型卡片下拉 + 推理强度 + 自定义模型编辑 / 删除。
- `AgentPicker`：角色下拉，内置五个默认角色模板，支持新增 / 编辑 / 删除。
- `PermissionModal`：工具授权，允许本次 / 拒绝。
- `QuestionPrompt`：`question` 工具的结构化表单，桌面和手机共用。
- `SessionList`：左侧会话历史（按 canonical location 取 `session.list`），顶部新建会话，悬停会话可重命名 / 删除；窄屏收进抽屉，桌面端可折叠。
- `Welcome` + `Prompts`：空会话的引导和快捷任务。
- `Actions`：助手消息的复制 / 重新生成按钮；弹窗、表单、状态灯用 antd。
- `SaveSkillModal`：把当前轮次操作提取成 `SKILL.md`，支持用 AI 重写。
- `TrajectoryView`：轨迹带、虚拟账本、上下文与输入输出检查器。

暗色主题在 `apps/web/src/core/lib/theme.ts` 里用 antd token 表达，antdX 组件复用同一套 token。

## 已知边界

- 单轮默认不限制模型 step 数；角色配置 `steps` 后达到上限会停止并追加一条 system 提示，输入「继续」可接着处理。
- 会话消息首屏 200 条，更早的消息可在正文顶部点「加载更早消息」继续往前翻；正文没有虚拟化，加载多页后 DOM 会持续增长。
- 轨迹只有消息级 `created` 和 step 级时间，没有逐 part 时间；上下文面板只显示标签；没有图片灯箱。
- 压缩只有自动阈值和上游超长重试；没有手动 `/compact`、后台预计算或按 token 精确保留窗口。
- 技能只读 `~/.agents/skills`：旧 `~/.config/opencode/skills` 里的自定义技能不会自动迁移，项目级技能目录不读。
- 附件入口在 M3 未接线；`capabilities.input` 里的图片声明仍可配置，但界面暂时不能从本地选图上传。
- 审批默认单次允许/拒绝；弹窗可切到完全权限让后续不再询问。手机端不能审批 write/bash。
- 挂起的审批和表单只存在内核内存：服务重启后未回答的表单丢失，再回复会得到 404。
- 没有 git 根归并：同一仓库的父子目录会显示为两个工作区；工作区重命名只存在本地 localStorage。
- 浏览器版需要手动启动内核并填 token；公网部署还要处理 CORS/同源反向代理。
- 旧 OpenCode 的会话、配置和技能不迁移，`lane.db` 从空库开始。
- 单用户本地模式：没有账号、云端沙箱、计费、多租户或模型 Key 托管。
- 不支持 MCP / LSP / 子代理 / 后台任务 / worktree 管理。
- `bash` 工具超时 10 秒；`web_search` 的匿名 Exa 免费层有限流。
- `node:sqlite` 需要较新的 Node（22.5+，部分 22.x 仍需 `--experimental-sqlite`）；Electron 自带运行时已满足。
- 根目录 ESLint 覆盖 `apps/web`、`apps/desktop`、`packages/*`（`bun run lint`），`apps/welcome` 用自己的配置，`apps/mobile`、`apps/server` 未纳入。类型检查用 `npx tsc -p apps/web/tsconfig.json`、`npx tsc -p apps/desktop/tsconfig.json`、`npx tsc --noEmit -p packages/kernel/tsconfig.json`、`npx tsc --noEmit -p apps/mobile/tsconfig.json`；单元测试用 `bun run test`（vitest）。
