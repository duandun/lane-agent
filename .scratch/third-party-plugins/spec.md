# 第三方插件加载与数据驱动视图

**Status:** done

## Problem Statement

Lane 的插件宿主目前只对内建插件友好。工具、模型、权限策略和技能来源已有注册接缝，但：

- 插件 manifest 只能声明一种 `kind`，而真实插件往往同时提供工具、视图和领域能力。
- 存储提供者虽然已经有契约和 SQLite 实现，但内核仍然直接打开 SQLite，插件注册的 provider 没有被使用。
- 视图注册表是写死在前端包里的白名单；内核侧的 `ctx.views` 是没有消费方的死接缝。第三方无法新增一种视图，也无法决定视图放在卡片还是活动组里。
- 没有统一的加载入口。内建插件在 server 里逐个数，测试注入走另一个参数，外部嵌入方没有可复用的启动 API。
- 第三方插件即使被加载，其视图在实时流里不会出现，必须刷新页面等落库后才可能显示。

结果是：声明支持 7 种插件能力，但只有 4 种真正可用，view 和 storage 基本是空壳，domain 只有枚举值。

## Solution

提供一个**启动期统一插件加载入口**，内部调用和外部嵌入方都使用同一套 `PluginSource`：

- 内核侧 `loadPlugins` 解析本地模块、校验 manifest、按声明的 `kinds` 暴露对应注册表，并负责依赖/版本/失败隔离。
- 渲染端 `loadViewPlugins` 在启动时加载插件提供的**单文件 ESM** 视图入口，把数据驱动的视图定义注册进 `kind → 组件 + schema + surface` 注册表。
- 一个插件包可以同时声明 `tool`、`view`、`domain` 等多个 kind；`domain` 是“多能力领域包”的打包标签，不是新的注册表。
- 视图必须是纯数据驱动：组件只接收经过 `propsSchema` 校验的 `descriptor.props` 和 `status`，不做 I/O、不读取实时会话；React 和 antd 由宿主注入，插件不打包自己的 React。
- 视图定义自带 `surface: 'card' | 'activity'`，取代前端写死的 kind 列表。
- storage provider 通过宿主注册并在启动时按配置选择，内核通过 provider 打开存储；运行期不切换。
- 所有插件模块都来自启动配置里的可信本地路径；本期不做 HTTP 热加载、不做不可信代码沙箱。

## User Stories

1. 作为 Lane 维护者，我想用一个统一的 `loadPlugins` 入口加载内建、测试和第三方插件，以便不再维护多套加载逻辑。
2. 作为 Lane 维护者，我想从 `lane.json` 或启动参数声明插件模块，以便外部嵌入方无需改内核代码就能接入插件。
3. 作为第三方插件作者，我想一个包同时声明 `tool`、`view`、`domain`，以便工具和它的渲染逻辑放在同一个包里发布。
4. 作为第三方插件作者，我想 manifest 用 `kinds` 声明多个能力，以便不再被单一 `kind` 卡住。
5. 作为 Lane 维护者，我想宿主只向插件暴露它声明的能力注册表，以便 tool 插件不能偷偷注册模型或存储。
6. 作为第三方插件作者，我想注册一种新的数据驱动视图 kind，以便工具结果不用改前端包就能渲染。
7. 作为第三方插件作者，我想给视图定义 `propsSchema`，以便宿主在持久化和渲染前校验数据。
8. 作为第三方插件作者，我想声明视图是 `card` 还是 `activity`，以便决定它独立成卡片还是进入“已处理”活动组。
9. 作为第三方插件作者，我想从宿主拿到 React 和 antd 组件，以便组件和宿主共享同一实例、主题和 hooks。
10. 作为第三方插件作者，我想只依赖传入的 props 渲染，以便历史回放和离线重放可复现。
11. 作为 Lane 用户，我想第三方工具的结果在运行结束后无需刷新页面就能看到，以便体验和内建工具一致。
12. 作为 Lane 用户，我想刷新页面后第三方视图仍能重放，以便历史消息可读。
13. 作为 Lane 用户，我想未知 kind、版本不兼容或 props 校验失败时看到通用卡片而不是白屏，以便插件出错不影响会话。
14. 作为 Lane 用户，我想某个第三方视图组件抛错时只有该视图降级，以便同一轮其他工具和消息继续显示。
15. 作为 Lane 维护者，我想插件初始化失败只禁用该插件并记录原因，以便一个坏插件不影响内核启动。
16. 作为 Lane 维护者，我想重复插件 id、重复工具名、重复 view kind/version 有明确报错，以便组合多个插件时行为可预测。
17. 作为 Lane 维护者，我想插件 manifest 的 API 版本和依赖版本不满足时拒绝加载并说明原因，以便避免运行期奇怪错误。
18. 作为 Lane 维护者，我想插件配置继续按全局 → 项目 → profile → runtime 合并，以便第三方插件和内建插件使用同一套配置规则。
19. 作为 Lane 维护者，我想 `/v1/plugins` 诊断输出插件的 kinds、状态、注册项、视图元数据和 renderer 入口，以便排查“为什么这个卡片没出现”。
20. 作为 Lane 维护者，我想 storage 插件在启动时注册并由配置选中，以便同一套内核可以换 SQLite 之外的后端。
21. 作为 Lane 维护者，我想 storage 提供者初始化失败时内核明确报错并停止，以便避免带着半初始化状态启动。
22. 作为 Lane 维护者，我想模型适配器插件继续通过宿主注册，以便第三方接入新的供应商或代理。
23. 作为 Lane 维护者，我想权限策略插件继续通过宿主注册，以便第三方对工具审批做统一管控。
24. 作为 Lane 维护者，我想技能来源插件继续通过宿主注册，以便技能可以来自本地目录、仓库或未来市场。
25. 作为第三方插件作者，我想 domain 插件能组合工具、视图、策略和技能来源，以便一次安装一套完整领域能力。
26. 作为 Lane 维护者，我想内建 profile（desktop-local / headless / test）继续与现有行为等价，以便升级对用户无感。
27. 作为 Lane 维护者，我想内建插件和第三方插件走同一套 manifest、加载和卸载路径，以便不维护两套扩展机制。
28. 作为 Lane 维护者，我想插件卸载时自动撤销它注册的工具、视图和事件，以便测试或嵌入方可以安全地重载。
29. 作为安全审查者，我想明确本期插件都是可信本地代码，permissions 仍只是声明而非隔离，以便不把“插件协议”误认为安全沙箱。
30. 作为第三方插件作者，我想插件资源由内核或桌面静态服务以受控方式提供，以便浏览器端能加载 renderer 入口且不用自己处理 CORS。
31. 作为 Lane 维护者，我想插件条目和插件配置在 `lane.json` 里分开表达，以便模块声明不被误当作配置覆盖层。
32. 作为未来的平台运营者，我想 profile 能组合不同的插件来源，以便桌面本地和托管沙盒装载不同能力（本期只做本地可信来源）。

## Implementation Decisions

### manifest 与能力声明

- `PluginManifest` 使用 `kinds: PluginKind[]`（至少一个），不保留单一 `kind` 字段；空数组和只有 `kind` 的旧形状都拒绝加载。
- 一个插件可同时声明 `tool`、`view`、`domain`。`domain` 是多能力领域包的标签，允许该插件注册 tools、views、policies、skill sources；它不新增注册表。
- 宿主按 `kinds` 限制 `PluginContext`：只暴露声明允许的注册表，未声明能力的注册调用直接报错。
- `permissions` 仍是声明和诊断信息，本期不做调用时强制或执行隔离。

```ts
type PluginManifest = {
  id: string;
  version: string;
  apiVersion: string;
  kinds: PluginKind[];
  permissions?: Permission[];
  dependencies?: Record<string, string>;
  configSchema?: ZodType;
  /** 可选的渲染端 ESM 入口；由插件资源服务提供。 */
  renderer?: string;
};
```

### 统一加载入口

- 内核侧新增 `loadPlugins(host, sources, options)`；`sources` 是运行期解析后的插件来源，支持两种：
  - 实例：内建插件、测试注入。
  - 模块：可信本地路径或包名，启动时 `import()` 并取默认导出的 `LanePlugin`。
- 加载顺序：内建 profile → 配置里的第三方来源 → 运行期 patch；依赖必须在之前加载。
- 源码/配置分层：`lane.json` 的 `plugins.entries` 声明模块来源，`plugins.config` 继续按插件 id 做配置覆盖；两者分开，不能把配置键当成条目。
- 启动 API 向嵌入方开放 `pluginSources`；Electron、CLI、测试都走同一个入口。
- 本期不提供 HTTP 加载/卸载端点；宿主内部的 `unload` 仍可用于测试和嵌入方。
- 外部来源解析失败、模块不存在、默认导出不是合法插件，都只禁用该来源并记录，不阻断其他插件。

### storage 接线

- 宿主增加带类型的 `storage` 注册表访问口，内建 SQLite provider 不再由 server 直接打开。
- 启动时按 profile/配置选择 storage provider id；选中后调用 provider 的 `open` 得到 `SessionStore`，其余路由和 agent 循环继续使用该 store。
- 只允许一个激活 provider；未选中时回退内置 SQLite。运行期不切换 provider。
- provider 初始化失败必须关闭已打开资源并让内核启动失败，避免半初始化状态。

### view 契约

- 内核侧 `ctx.views.register` 有类型：

```ts
type KernelViewDefinition = {
  kind: string;
  version: number;
  surface: 'card' | 'activity';
  propsSchema: ZodType;
};
```

- `attachToolViews` 在写入消息前用注册表校验 `ViewDescriptor`：kind 必须已注册、version 必须匹配、props 必须通过 schema；不合法只跳过该视图，不影响消息落库。
- 渲染端 `ViewDefinition` 增加 `surface` 和 `propsSchema`；`render` 只接收校验后的 props 和 `status`。
- 移除前端写死的 `ACTIVITY_VIEW_KINDS`；卡片/活动分类改为查询注册表的 `surface`，未知 kind 默认按卡片回退。
- 内建视图映射保持不变：`file-diff`/`question`/`approval` 是 card，`terminal`/`search`/`web` 是 activity。

### 渲染端 view 插件

- 新增 `loadViewPlugins(sources, { registry, ui })`：启动时动态 import renderer ESM，调用插件 `setup(api)`，把定义注册进注册表；`id` 由内核来源传入，renderer 不再自带 manifest；返回成功/失败列表。
- 插件入口是单文件 ESM，不允许裸导入 `react` / `antd` / `zod`；宿主通过 API 注入 React、受控的 antd 组件子集和 zod，保证 hooks、主题、组件实例和 props 校验一致。
- `render` 是纯函数：只读经过 schema 校验的 props，不访问网络、文件、会话状态；宿主不向它注入 session/chat 句柄。
- 同一插件重复注册相同 kind/version 报错；不同插件注册同一 kind/version 也报错；允许注册同 kind 的不同 version，由解析时精确匹配。
- 单个视图 render 抛错由 `ViewRenderer` 捕获并降级为通用卡片；一个渲染失败不影响同一活动组的其他视图。
- 插件组件的样式约定使用宿主 antd 组件、设计 token 和内联样式；插件自带 Tailwind 类的构建不在本期保证。

### 插件资源服务

- 内核或桌面静态服务提供受控的插件资源路由，只服务已声明来源目录下的文件，带正确 MIME 和 CORS。
- `/v1/plugins` 诊断返回每个已加载插件的 `renderer` 入口 URL；渲染端连接后据此加载视图插件。
- 浏览器版和 Electron 版走同一资源路由；Electron 不新增专用 IPC。

### 实时可见性

- 第三方工具的描述符在轮次结束时落库；客户端在一轮正常结束后至少重拉一次当前会话消息，保证新描述符无需刷新即可显示。
- 本轮运行中是否能提前显示第三方视图不在本期保证；内建 presenter 的实时路径保持不变。

### 诊断

- `/v1/plugins` 快照包含：插件 id、版本、kinds、状态、失败原因、注册项、视图元数据（kind/version/surface）、storage 选中 id、renderer URL。
- `?profile=<id>` 的临时宿主诊断继续可用，并包含同样的字段。

## Testing Decisions

好的测试只断言外部可观察行为：插件是否加载、注册项是否出现、诊断输出、描述符校验结果、视图解析与回退；不测私有字段和内部函数。

采用双接缝：

1. **内核插件宿主 API**（扩展现有 `createPluginHost` 接缝）：
   - manifest 多 kinds、能力隔离、空 kinds 拒绝。
   - `loadPlugins` 的实例来源与临时文件模块来源、默认导出校验、模块缺失/初始化失败隔离。
   - 依赖/API 版本/重复 id/重复工具名错误。
   - 配置按 base → profile → runtime 合并，插件 schema 校验。
   - view 元数据注册、storage provider 注册与选择。
   - 卸载后注册项消失，disposer 生效。
   - 使用临时目录里的 fixture 插件模块，不 mock 模块解析。

2. **渲染端视图插件 loader**（新增纯接缝）：
   - `loadViewPlugins` 用临时 fixture ESM 注册假组件，断言 kind/version/surface/propsSchema 进入注册表。
   - 重复 kind/version、API 版本不兼容、模块加载失败时返回失败且不影响其他插件。
   - 解析注册表时精确匹配版本，未知 kind/version 走回退。
   - 不引入 React 测试库，不断言 DOM；组件用普通函数替身。

3. **现有 HTTP 接缝**（`/v1/plugins`）：
   - 默认 `desktop-local` 仍加载原有插件。
   - 诊断包含 kinds、view 元数据、storage 选中 id 和 renderer 入口。
   - `?profile=` 临时加载仍可用。

4. **协议 schema**（现有 lane-protocol 测试）：
   - `ViewDescriptor` 与 view 定义的 schema 校验。
   - props 校验失败的描述符不会进入消息。

先例：`packages/lane-plugin/test/host.test.ts`、`packages/kernel/test/profiles.test.ts`、`packages/kernel/test/server.test.ts`、`apps/web/test/views.test.ts`。测试模块集中在这些接缝，不新增 React 渲染测试设施。

## Out of Scope

- HTTP 运行时加载/卸载、热更新、市场、签名、下载安装。
- 不可信插件隔离、iframe 沙箱、进程隔离；本期插件全部是可信本地代码。
- 第三方视图组件的任意 CSS/Tailwind 构建协议；只保证宿主 antd 组件和设计 token。
- `actions` 的分发与交互回调；描述符里的 actions 仍保留但不消费。
- RSC/SSR 卡片、服务端渲染视图。
- 多租户控制面、托管沙盒、每用户插件集。
- 存储 provider 的运行期切换和跨 provider 数据迁移。
- 把 agent 循环、HTTP 路由、压缩、多会话运行态插件化。
- 第三方 view 在流式过程中的增量渲染；只保证轮次结束后的可见与历史回放。

## Further Notes

- 与 ADR 0001 的关系：ADR 要求不可信的开放卡片走 iframe/沙箱隔离。本期的第三方插件是**启动期加载的可信本地代码**，使用插件协议而不是 iframe；等要开放不可信插件时，仍需单独补沙箱和权限执行。
- 现有 7 种 kind 中，tool/model/policy/skill-source 已经可用；本 spec 的主要新增是多 kinds、统一入口、storage 接线、view 契约与渲染端 loader。
- 建议实现顺序：manifest kinds 与能力隔离 → `loadPlugins` → storage 接线 → view 元数据与 surface → 渲染端 loader/资源服务 → 示例插件与诊断完善。
- 迁移时保持 `desktop-local` 等价：内建插件改为 `kinds`，配置与加载顺序不变。
- 插件作者体验的代价：不能直接 `import { Button } from 'antd'`，必须使用宿主注入的 UI kit；这是换取共享 React 实例和主题一致性的决定。
