# @lane/lane-view-api

渲染端视图插件的**类型契约**。只包含类型，没有运行时代码；React、antd 和 zod 由宿主注入。

- `ViewPlugin`：模块默认导出，只有一个 `setup(api)` 和可选 `dispose()`。
- `ViewPluginApi`：`React`、受控的 antd 组件子集、`zod` 和 `register`。
- `ViewPluginDefinition`：`kind / version / surface / propsSchema / render`。
- `ViewPluginRenderContext`：只包含 `status`，不暴露会话或网络句柄。
- 经典 JSX 模式的全局 `JSX` 命名空间也在这里声明。

插件包的 `tsconfig.build.json` 继承 `@lane/lane-view-api/tsconfig.plugin.json`；插件包自带 `scripts/check-output.mjs`，用于检查产物没有 React/antd/zod 裸导入。
