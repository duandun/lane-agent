# 04: web 搜索工具插件（web_search）

**What to build:** 把 `web_search` 做成内置 web 插件，保留 Exa / DeepSeek Search / 匿名免费层的选择逻辑和错误行为；agent 工具装配通过注册表使用它。

**Blocked by:** 01（插件契约与宿主 MVP）

**Status:** done

- [x] web_search 通过插件注册，搜索后端选择逻辑不变
- [x] Exa、DeepSeek 和匿名免费层的错误/返回结构保持现有行为
- [x] 禁用 web 插件后 web_search 从工具列表消失，其他工具不受影响
- [x] `/v1/chat` 或工具级测试覆盖三种搜索后端与失败路径

## Comments

- 2026-12-04 完成。新增 `lane.tool.web` 内置插件注册 `web_search`；`runChat` 移除了 web 搜索的默认构造，改为按本轮上下文解析插件工具。
- `ToolRuntimeContext` 增加 `webSearchKey` / `deepseekSearchKey`；`StartChat`/`RunChat` 新增 `toolResolver(context)`，服务端在模型解析后把 Exa key 和 DeepSeek key 传给插件工厂。
- 后端选择逻辑保持在 `makeWebSearchTool`：Exa key 优先；官方 DeepSeek provider 走 `/v1/tools/search`；都没有时走 Exa 匿名免费层。现有 `websearch` 测试覆盖匿名、DeepSeek、Exa 优先级和错误路径。
- 禁用 web 插件后 `web_search` 消失；`builtinPlugins` 测试覆盖注册/卸载和 requiresPermission=false。
- 验证：286 个测试全过；kernel/web tsc、lint、`build:main`、`build:app` 通过。
