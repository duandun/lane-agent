# Lane 视图插件模板

一个可直接编译的视图插件示例。产物是单文件 ESM，React、antd 和 zod 都由 Lane 宿主注入，插件不打包自己的副本。

## 快速开始

在仓库根目录：

```bash
bun install
cd templates/view-plugin
bun run typecheck
bun run build
```

产物在 `dist/plugin.js`。`bun run check` 会拒绝任何残留的 `react` / `antd` / `zod` / `react/jsx-runtime` 裸导入。

## 契约

从 `@lane/lane-view-api` 导入类型，不要自己复制声明：

```ts
import type { ViewPlugin, ViewPluginApi } from '@lane/lane-view-api';

export default {
  setup(api) {
    api.register({
      kind: string,
      version: number,
      surface: 'card' | 'activity',
      propsSchema: api.zod.object({ ... }),
      render(props, { status }) { ... },
    });
  },
} satisfies ViewPlugin;
```

- `api.React`、`api.ui`、`api.zod` 由宿主注入，必须使用它们，不要 `import` 这些包。
- `render` 是纯函数：只读经过 `propsSchema` 校验的 `props` 和 `status`，不做 I/O、不读取会话状态。
- `surface: 'card'` 独立成卡片；`surface: 'activity'` 放进“已处理”活动组。
- `propsSchema` 用 `api.zod` 定义；宿主要在渲染前校验，失败会降级为通用卡片。
- 视图插件不再自带 manifest；id 由内核插件来源传入，入口路径写在插件 manifest 的 `renderer`。
- 单个视图 `render` 抛错只降级这张卡片，不影响其他视图。

## JSX 是怎么编译的

插件入口不允许裸导入，所以不能使用 React 的默认 JSX runtime。本模板用 TypeScript 的经典 JSX 模式，把 factory 指向注入的 `api`；这些设置由 `@lane/lane-view-api/tsconfig.plugin.json` 提供：

```json
{
  "jsx": "react",
  "jsxFactory": "api.React.createElement",
  "jsxFragmentFactory": "api.React.Fragment"
}
```

源码顶部也保留了 pragma，方便换用其它构建工具：

```tsx
/** @jsx api.React.createElement */
/** @jsxFrag api.React.Fragment */
```

这意味着：

- JSX 必须写在 `setup(api)` 或 `render` 内部，保证 `api` 在作用域里；模块顶层写 JSX 会找不到 `api`。
- 编译用 `tsc -p tsconfig.build.json`，产物是单文件 ESM。
- `jsx.d.ts` 不再需要：全局 JSX 命名空间由 `@lane/lane-view-api` 提供。
- 类型检查需要 `react` / `antd` / `zod` 的类型包，但它们只用于类型，不会进入产物。

## 本地加载

开发期 Lane web 通过 `VITE_LANE_VIEW_PLUGINS` 接收逗号分隔的模块 URL：

```bash
# 例如把产物放到一个可被浏览器访问的地址
VITE_LANE_VIEW_PLUGINS=/path/to/plugin.mjs bun run dev
```

生产环境由内核的 `/v1/plugins/:id/renderer` 资源路由发现并加载；插件 manifest 的 `renderer` 指向产物。本模板只保证产物符合加载器的单文件 ESM 约束。

## 文件

- `src/plugin.tsx` — 示例插件
- `tsconfig.json` — 类型检查配置
- `tsconfig.build.json` — 构建配置，继承 `@lane/lane-view-api/tsconfig.plugin.json`

构建和检查只依赖 `@lane/lane-view-api` 的包内 tsconfig；`scripts/check-output.mjs` 随模板走，可把本目录作为独立包拿走。
