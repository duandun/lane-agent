# Domain 插件示例：todo

一个包同时声明 `tool`、`view`、`policy`、`domain`，并用 `templates/view-plugin/` 的构建方式编译 TSX。演示领域能力插件的最小完整形态：

- `src/plugin.ts` — 内核入口：注册 `todo_add` / `todo_clear` 工具、`todo-card` 视图定义和自定义审批策略。
- `src/renderer.tsx` — 渲染端入口：注册 `todo-card` 组件，只使用宿主注入的 React、antd 和 zod；类型来自 `@lane/lane-view-api`。
- `lane.json.example` — 加载构建产物。

## 构建

在仓库根目录：

```bash
bun install
cd examples/domain-plugin
bun run typecheck
bun run build
```

产物是 `dist/plugin.js` 和 `dist/renderer.js`。构建后的检查会确认 renderer 没有残留 `react` / `antd` / `zod` / `react/jsx-runtime` 裸导入。

示例只依赖 `@lane/lane-plugin` 和 `@lane/lane-view-api`：`add` / `check` 脚本在示例自己的 `scripts/` 里，`tsconfig.build.json` 继承 `@lane/lane-view-api` 的包内配置，因此可以把本目录作为独立包拿走。

## 一键加入 agent

```bash
bun run add                            # 先构建，再逐步询问写入位置
bun run add --project ~/code/my-app    # 只对某个项目生效：<dir>/.lane/lane.json
bun run add --config /path/to/lane.json
```

脚本会校验产物 manifest，把绝对路径按 module 去重写进 `plugins.entries`，其他配置原样保留。内核在启动时加载插件，需要重启桌面端或内核后生效。

也可以手动合并 `lane.json.example` 的 `plugins.entries`，把路径改成实际绝对路径或相对该 `lane.json` 的路径，然后重启内核：

```json
{
  "plugins": {
    "entries": [
      {
        "module": "/absolute/path/to/examples/domain-plugin/dist/plugin.js"
      }
    ]
  }
}
```

工具被模型调用后，`present` 生成 `todo-card` 描述符并随消息落库；web 端从 `/v1/plugins` 发现 `renderer` 入口并加载组件。描述符只依赖消息数据，刷新页面后仍可回放。

## 契约要点

- **manifest**：`kinds: ['tool','view','policy','domain']`，`renderer: './renderer.js'`（相对插件模块），`apiVersion` 必须与宿主一致。
- **工具**：`requiresPermission` 决定是否弹审批；`present(input, output)` 是纯函数，返回 `ViewDescriptor[]`，不能做 I/O。
- **策略**：示例注册 id 为 `permission-mode` 的策略，保留内置的 write/edit/bash 规则，并额外要求 `todo_clear` 在 `workspace` 模式下也审批。策略按加载顺序，后加载的同 id 策略覆盖先前的。
- **内核视图定义**：`ctx.views.register({ kind, version, surface, propsSchema })`；宿主在落库前校验描述符。
- **渲染端视图**：`api.register({ kind, version, surface, propsSchema, render })`；`render` 只读经过校验的 props 和 `status`。
- **UI 注入**：`api.React`、`api.ui`、`api.zod`；不要 `import react/antd/zod`，避免第二份 React 实例。
- **JSX**：使用 pragma 指向 `api.React.createElement`；构建配置在 `tsconfig.build.json`。
- **纯数据驱动**：视图不做 I/O、不读取会话状态；副作用放在工具执行里。
- **surface**：`card` 独立成卡片，`activity` 进入“已处理”活动组。
- **可信边界**：插件是启动期加载的可信本地代码，不是沙箱；`permissions` 目前只是声明。

## 验证

- `packages/kernel/test/domain-plugin.test.ts` 覆盖 entries 加载 → 工具执行 → 描述符落库 → renderer 资源路由。
- `apps/web/test/domain-plugin.test.ts` 覆盖 renderer 注册、消息解析与卡片分类。
- 根目录 `vitest.globalSetup.ts` 会在测试前构建这个示例。
