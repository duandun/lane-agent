# Lane 架构升级：页面能力收口到内核 HTTP API

## 意图与背景

当前渲染端仍然直接依赖 Electron preload 暴露的 `window.appBridge` 做文件、配置、技能、
应用信息等操作。同一套页面在浏览器版只能走另一条分支（`client.file.*`），配置语义也随
运行环境变化（桌面端写 app 数据目录，浏览器版写项目目录），mobile/CLI 无法复用这些能力。

这次升级把「页面用到的业务能力」统一收口到本地内核的 HTTP API：页面只和内核通信，
Electron 主进程只保留启动/停止内核和极少数原生桌面能力。目标是让桌面端、浏览器版、
mobile 和 CLI 共享同一套服务接口与配置语义，同时缩小 IPC 的攻击面和维护成本。

「同一份配置」指**连接同一个内核的所有客户端**共享该内核的全局配置；桌面内嵌内核
（`<userData>/lane/lane.json`）和独立 CLI（`~/.config/lane/lane.json`）仍各自持有
自己的全局配置，不做跨启动模式的路径统一或数据迁移。

## 目标 / 非目标 / 反目标

**目标**

- 文件、配置、技能、应用信息全部通过内核 `/v1` HTTP API 提供，页面不再直接走 IPC。
- 桌面端与浏览器版共用同一套页面调用路径，不再按 `appBridge` 分支实现业务逻辑。
- 配置文件按语义化写接口维护，读取保持通用分层；mobile/CLI 可以直接复用。
- 删除不再需要的 IPC 通道、preload 暴露和 `bridge.ts` 类型。

**非目标**

- 不改聊天流、会话存储、权限审批、模型目录等已有内核协议。
- 不把目录选择、打开文件夹、局域网手机端点、内核 URL/token 启动信息搬进内核。
- 不引入账号、云端配置同步或新的鉴权模型（仍是本地 Bearer token）。

**反目标**

- 不在内核和页面各维护一份配置规则。
- 不为了兼容旧客户端保留双路径 IPC；桌面端与 Web 一起发布。
- 不把 `~/.agents/skills` 的受管技能保护只留在 Electron 主进程。

## 边界与例外

页面只和内核 HTTP API 通信，以下能力保留在 `window.appBridge`：

| 能力                   | 通道                                     | 原因                           |
| ---------------------- | ---------------------------------------- | ------------------------------ |
| 选择项目目录           | `dialog:selectDirectory`                 | 需要系统原生对话框             |
| 在文件夹中显示         | `shell:openPath`                         | 需要系统文件管理器             |
| 局域网手机端点         | `lan:start` / `lan:setCode` / `lan:stop` | 由 Electron 主进程持有生命周期 |
| 启动时拿内核地址/token | `service:local`                          | 页面连接内嵌内核的引导信息     |

页面里允许保留少量 `appBridge?.xxx` 判断，仅用于显示/禁用桌面专属入口（如目录选择按钮、
「在文件夹中显示」菜单），不承载业务逻辑。

以下通道删除：`fs:*`、`skills:*`、`config:*`、`app:ping`、`exec:npx`、`app:info`。
`app:serverHealth` 只用于中继 socket 的诊断日志，直接移除该日志，不再保留通道。

## 关键决策

| 主题          | 决定                                                                     | 备注                                                                  |
| ------------- | ------------------------------------------------------------------------ | --------------------------------------------------------------------- |
| Service 形态  | 本地内核 HTTP API                                                        | 页面只和内核通信；Electron 只负责生命周期与原生能力                   |
| 配置读        | 通用分层读：合并结果 + 单层原始配置                                      | 返回明文，包括 provider API key                                       |
| 配置写        | 语义化接口：模型、角色、身份指令                                         | 内核负责合并、校验、写入                                              |
| 模型/身份落点 | 每个内核自己的全局配置（`opts.configPath` 同目录）                       | 同一内核的所有客户端共享；桌面与 CLI 的路径不统一、不迁移             |
| 角色落点      | 项目级 `location/.lane/lane.json`                                        | 与现有一致                                                            |
| 旧项目级配置  | 不自动迁移                                                               | 项目层模型仍参与运行时合并，但全局编辑器不展示/不修改；旧身份指令保留 |
| 技能保存      | 内核 `skillsRoot`                                                        | 受管技能、`.installed`、软链接保护一并搬入                            |
| 文件          | 扩展 `/v1/files`，所有路径仍走 `resolveWithin`                           | 增加列目录与二进制写入                                                |
| 应用信息      | `/v1/info`                                                               | 只返回 UI 用到的 cwd/platform/arch                                    |
| 客户端共享    | DTO 放 `packages/lane-protocol`，fetch 客户端放新 `packages/lane-client` | 内核只依赖协议包；聊天 transport 暂留 web                             |
| 兼容性        | 不做旧 IPC 兼容                                                          | 桌面端与 Web 同版本发布                                               |

配置读接口返回明文密钥是明确取舍：内核 token 已经代表本机完整控制权，脱敏会让桌面模型
编辑弹窗和 CLI 都拿不到旧 key，收益有限。

## API 设计

### 文件

```
GET  /v1/files?location=&path=            读文本（已有，1MB 上限）
POST /v1/files?location=&path=            写文本（已有，1MB 上限）
GET  /v1/files/list?location=&dir=        列目录（新增）
POST /v1/files/bytes?location=&path=      写二进制（新增）
```

- `files/list` 返回 `{ entries: [{ name, path, dir }] }`，路径为相对 location、正斜杠分隔；
  排序规则与现有 `fs:list` 一致（目录优先，再按名称）。
- `files/bytes` 请求体 `{ data: base64 }`，上限 10MB；路径校验与文本写入相同。
- 所有路径校验复用内核已有的 `resolveWithin`（词法 + realpath），不经过 Electron。

### 配置

```
GET   /v1/config?location=                合并后的有效配置（明文）
GET   /v1/config?location=&layer=global   全局层原始配置
GET   /v1/config?location=&layer=project  项目层原始配置

PUT    /v1/config/models/{providerID}/{modelID}      新增/更新自定义模型
PATCH  /v1/config/models/{providerID}/{modelID}      更新模型字段（如 reasoningEffort）
DELETE /v1/config/models/{providerID}/{modelID}      删除自定义模型

GET    /v1/agents/templates                        内置角色模板
PUT    /v1/config/agents/{id}?location=            新增/更新项目角色
DELETE /v1/config/agents/{id}?location=            删除项目角色
POST   /v1/config/agents/seed?location=            写入缺失的内置角色模板

POST   /v1/config/identity                         确保身份文件存在并写回 instructions
```

- 所有配置读返回 `{ config: <object> }`；文件不存在返回 `{ config: {} }`（200），不区分空层和缺失层。
- 模型编辑器读 `layer=global`，角色编辑器读 `layer=project`；合并结果只用于展示/诊断。项目层
  里的 provider 仍参与运行时目录，但不会被全局模型接口修改或删除。
- 模型写接口只接受内核认识的字段，当前表单用到的 provider `name` / `env` / `package` /
  `settings.baseURL` / `settings.apiKey` 和 model `name` / `settings`（如
  `supportsDeveloperRole`）/ `capabilities` / `limit` / `cost` / `reasoningEffort` 都允许；
  其他 provider/模型原样保留。
- `PUT` 是深合并 upsert：未提供的字段保留；`null` 删除可选字段；省略 `apiKey` 保留旧 key；
  `package` 只接受 `openai-compatible`（或省略）。`previousModelID` 用于编辑时改模型 ID
  （删除旧条目后写入新条目）。
- `PATCH` 使用同样的合并规则且要求条目已存在；`reasoningEffort: null` 表示删除该字段。
- 角色写接口只操作项目配置；`seed` 使用内核内置模板，不覆盖已存在 id，命中后返回写入数量。
- 身份指令默认文案、默认角色模板从 Web 迁到内核；`POST /v1/config/identity` 幂等：
  文件已存在不覆盖，instructions 已包含绝对路径不重复追加。
- `GET /v1/config` 的合并顺序与 `loadLaneConfig` 一致：全局 → 项目，项目覆盖同名标量。
- 旧浏览器版写入项目 `.lane/lane.json` 的模型和 `.lane/lane-identity.md` 不自动迁移：
  项目层模型继续参与运行时合并，但全局编辑器看不到；旧身份指令保留，用户可自行清理。

### 技能

```
GET  /v1/skills?location=       列表（已有，响应增加 root / agentDesktopBin）
POST /v1/skills                 保存 SKILL.md（新增）
```

- 保存请求 `{ name, description, body, overwrite? }`；响应保持
  `{ ok: true, path } | { ok: false, reason, message }`，`reason` 为
  `invalid | managed | exists | symlink`。
- 校验与现有 `skills:save` 一致：kebab-case、正文 256KB、`.skill-lock.json` 受管技能、
  目标目录/文件软链接、`.installed` 标记、同名覆盖确认。
- `agentDesktopBin` 由内核按 `skillsRoot` 推导（Windows 用 `.exe`），不再由主进程探测。

### 应用信息

```
GET /v1/info → { cwd, platform, arch }
```

`cwd` 使用内核启动时的 `defaultLocation`，避免双击启动时返回文件系统根目录。Electron /
Node 版本等字段当前没有 UI 使用，不返回。

## 包与目录结构

依赖方向：

```
apps/web（以及未来的 mobile / CLI 脚本）→ @lane/lane-client → @lane/lane-protocol
packages/kernel → @lane/lane-protocol（只用于 DTO / 请求校验）
```

```
packages/
  lane-protocol/src/
    messages.ts            UIMessage / LaneMessage（现有）
    api/
      config.ts            配置读取、模型/角色 patch、identity
      files.ts             文件列表与二进制写入
      skills.ts            技能保存
      info.ts              /v1/info
  lane-client/src/
    http.ts                request / 统一错误映射
    client.ts              createLaneClient({ baseUrl, token })
    config.ts / files.ts / skills.ts / info.ts
  kernel/src/
    server.ts              路由，用 lane-protocol 的 DTO 校验
    configApi.ts           分层读取与语义化写入
    skills.ts              技能列表与保存规则
apps/web/src/core/lib/
  client.ts                makeClient(conn) 只做 conn → createLaneClient
  bridge.ts                只保留桌面例外（dialog / shell / lan / localService）
apps/desktop/src/ipc/      只保留 dialog、shell、lan、local-service
```

- 两个包保持源码直出（`main: src/index.ts`），和现有 `lane-protocol` / `kernel` 一样，不加构建步骤。
- `lane-client` 只依赖 `fetch`，不依赖 React/Electron；聊天传输 `createLaneChatTransport`
  暂留 `apps/web`，客户端包只做 REST。
- 内核不依赖 `lane-client`，避免服务端引入客户端代码。
- Web 的 React 状态封装（`useLaneChat`、`useLaneSession`）仍留在 `apps/web`。

## 页面对应改造

- `packages/lane-client`：由现有 `apps/web/src/core/lib/laneClient.ts` 迁移而来，新增
  `config`、`skill.save`、`file.list`、`file.writeBytes`、`info`；`skill.list` 响应扩展。
  `apps/web/src/core/lib/client.ts` 的 `makeClient` 改为调用 `createLaneClient`。
- `laneConfig.ts`：改为全部走 `client`。模型/身份走全局配置语义接口；角色/seed 走项目
  接口；删除所有 `appBridge.laneConfig.*` 分支。模型编辑用 `layer=global`，角色编辑用
  `layer=project`。
- `SaveSkillModal.tsx`：保存走 `client.skill.save`；`skills.info` 走技能列表响应。
- `useAttachments.tsx`：目录列举与二进制写入走 `client.file.*`。
- `App.tsx` / `Connect.tsx`：仍用 `appBridge.localService()` 拿 URL/token；之后用
  `client.info()` 获取 cwd。目录选择、打开文件夹继续使用 `appBridge`，用 `!!appBridge`
  控制入口显示。
- `socket.ts`：删除 `serverHealth` 诊断调用；局域网端点相关逻辑不变。

## 内核实现要点

- 新增配置读写 helper（建议 `packages/kernel/src/configApi.ts`），负责分层读取、
  原子写入与字段校验；`server.ts` 只做路由。
- 身份文件路径：`join(dirname(opts.configPath), 'lane-identity.md')`；`instructions`
  写回全局配置。
- 默认角色模板与身份文案放在内核（`agents.ts` / `config.ts` 或独立 `defaults.ts`），
  Web 通过 `/v1/agents/templates` 获取，避免两端副本。
- 技能保存逻辑从 `apps/desktop/src/ipc/skills.ts` 迁入内核，复用 `resolveWithin` 与
  `realpath`；删除 preload 与 IPC handler。
- 删除 `apps/desktop/src/ipc/{fs,exec,skills,config,health}.ts` 中对应通道；
  `bridge.ts` 类型与 `preload.cts` 同步收缩。
- 所有新接口沿用 Bearer token 鉴权与统一 `{ code, message, retryable }` 错误体。

## 迁移顺序

1. **共享契约与客户端**：`lane-protocol` 增加 API DTO；新建 `lane-client`，把现有
   `laneClient.ts` 迁入并补新方法；Web 改为从包导入。此阶段接口行为不变。
2. **内核接口 + 测试**：文件 list/bytes、配置读写、技能保存、info；不删除 IPC。
3. **Web 调用迁移**：`laneConfig`、弹窗、附件改用新接口和语义端点。
4. **删除 IPC**：preload、bridge 类型、主进程 handler；同步更新桌面端检查脚本与测试。
5. **文档**：更新 CLAUDE.md / README 的 Node 能力与数据流说明。

每阶段保持现有测试通过；第 4 阶段前 Web 不允许再引用待删除通道。

## 测试

- 内核：配置分层读写与合并、模型 upsert/patch/delete、角色 seed 不覆盖、身份幂等、
  文件 list 排序与越界拒绝、二进制写入、技能保存的 managed/exists/symlink/overwrite、
  `/v1/info`。
- 契约/客户端：`lane-protocol` 的 DTO 用例；`lane-client` 的请求构造、错误映射和响应解析
  （用本地 mock server，不依赖内核）。
- Web：`laneConfig` 单测改为 mock `LaneClient`；`seed-identity-app.test.ts` 改写为接口
  语义；附件与技能保存相关测试更新。
- 手工：桌面端新建/编辑自定义模型、角色、身份；浏览器版连内核验证写入全局配置；
  `bun run build:main && node dist/kernel.mjs` 跑一遍接口。

## 风险与已知限制

- 浏览器版自定义模型/身份改为写入**内核所在机器**的全局配置；桌面内嵌内核与独立 CLI
  各自持有自己的全局文件，不做跨启动模式统一或数据迁移。
- 旧浏览器版写在项目 `.lane/lane.json` / `.lane/lane-identity.md` 的配置不自动迁移：
  项目层模型仍参与运行时合并但全局编辑器不可见，旧身份指令可能与全局身份同时生效。
- 配置读返回明文 provider key；任何持有内核 token 的客户端都能读取。
- 二进制写入使用 base64，体积约为原始 1.33 倍；10MB 上限对截图足够，更大的附件需要另设流式接口。
- 配置写入是「读-改-写」，多客户端同时编辑同一文件最后写入者获胜；本地单用户场景接受。
- 删除 `app:serverHealth` 后失去中继健康检查日志；socket.io 自身错误仍会打印。
- 技能保存的软链接/受管规则必须与主进程旧实现逐条对齐，迁移时要补回归测试。
- 旧的 `appBridge` 调用若在迁移中遗漏会在浏览器版静默为空；第 3 阶段前用全局搜索确认。
