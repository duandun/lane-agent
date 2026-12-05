# Weather 插件示例：天气卡片

联网查询天气并输出一张类似 Apple 天气的卡片，底色随晴天 / 多云 / 阴天 / 雨 / 雪 / 雷雨和昼夜变化：

- `src/plugin.ts` — 内核入口：注册 `weather` 工具和 `weather-card` 视图定义。
- `src/renderer.tsx` — 渲染端入口：注册 `weather-card` 组件，只用宿主注入的 React / zod；类型来自 `@lane/lane-view-api`。
- `lane.json.example` — 加载构建产物。

工具描述里明确让模型用 `weather` 代替 `web_search` 回答天气问题：模型传入城市名，插件先走
[Open-Meteo](https://open-meteo.com/) 的地理编码，再取当前天气和当日最高/最低温。接口不需要
API key；`manifest.permissions` 声明了 `net`。

工具标了 `endsTurn: true`：结果落库后本轮直接结束，不会再多一轮「天气晴朗，请注意保暖」这类
和卡片重复的文字回答。

## 构建

在仓库根目录：

```bash
bun install
cd examples/weather-plugin
bun run typecheck
bun run build
```

产物是 `dist/plugin.js` 和 `dist/renderer.js`。构建后的检查会确认 renderer 没有残留
`react` / `antd` / `zod` / `react/jsx-runtime` 裸导入，并且是单文件（renderer 里有相对 import
时无法被宿主以 Blob 方式加载）。

示例只依赖 `@lane/lane-plugin` 和 `@lane/lane-view-api`：`add` / `check` 脚本在示例自己的 `scripts/` 里，
`tsconfig.build.json` 继承 `@lane/lane-view-api` 的包内配置，因此可以把本目录作为独立包拿走。

## 一键加入 agent

```bash
bun run add                            # 先构建，再逐步询问写入位置
bun run add --project ~/code/my-app    # 只对某个项目生效：<dir>/.lane/lane.json
bun run add --config /path/to/lane.json
```

也可以手动合并 `lane.json.example` 的 `plugins.entries`，把路径改成实际绝对路径或相对该
`lane.json` 的路径，然后重启内核：

```json
{
  "plugins": {
    "entries": [
      {
        "module": "/absolute/path/to/examples/weather-plugin/dist/plugin.js"
      }
    ]
  }
}
```

启用后问「北京天气怎么样」，模型调用 `weather`，工具输出经 `present` 变成 `weather-card`
描述符，随消息落库；web 端从 `/v1/plugins` 发现 renderer 并加载组件。刷新页面后卡片仍可回放。

## 契约要点

- **present 是纯函数**：只读工具输入/输出，返回描述符；网络请求放在 `execute`。
- **endsTurn**：内核在工具调用后不继续跑模型（`stopWhen` + `hasToolCall`），assistant 只留下
  tool part 和卡片；适合用卡片直接交付的工具。
- **props 只放数据**：城市、温度、体感、湿度、风速、最高/最低温、`conditionKey`、`isDay`；
  底色由 renderer 根据 `conditionKey + isDay` 决定，不在内核拼样式。
- **WMO 天气码** → `weatherCondition()` 归类；未知码按阴天处理，取不到城市或天气时抛错，
  不产出卡片。
- **夜间配色**：白天按天气给渐变，夜间统一深蓝；雪天白天用深色文字保证对比度。
- **可信边界**：插件是启动期加载的可信本地代码；`permissions` 目前只是声明。

## 验证

- `packages/kernel/test/weather-plugin.test.ts` 覆盖注册、WMO 码映射、联网结果 → 描述符、
  以及取不到城市时的失败路径（fetch 被 stub，不访问网络）。
- `apps/web/test/weather-plugin.test.ts` 覆盖 renderer 注册、props 校验和不同天气的底色差异。
- 根目录 `vitest.globalSetup.ts` 会在测试前构建这个示例。
