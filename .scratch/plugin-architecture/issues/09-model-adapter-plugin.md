# 09: 模型适配器插件化

**What to build:** 抽出 `ModelAdapter` 接缝，把 OpenAI 兼容适配器做成内置插件；`/v1/models` 和 `/v1/chat` 通过注册表解析模型。现有 lane.json 模型配置、推理强度和自定义模型行为不变。

**Blocked by:** 01（插件契约与宿主 MVP）

**Status:** done

- [x] 模型适配器通过注册表提供，OpenAI 兼容适配器作为内置插件
- [x] `/v1/models` 仍按现有合并配置返回模型列表和元数据
- [x] `/v1/chat` 使用当前模型配置、推理强度和自定义模型，行为不变
- [x] 测试可以注册假适配器并驱动一轮聊天
- [x] 禁用模型插件后对应模型不可用，其他能力不受影响
- [x] 现有模型和聊天测试保持绿色

## Comments

- 2026-12-04 完成。`@lane/lane-plugin` 新增泛型 `ModelAdapter`（`supports` + `create`），`PluginContext.models` 类型化，宿主新增 `models()` 读取已加载适配器。
- 内置 `lane.model.openai-compatible` 插件注册 `openAICompatibleModelAdapter`；`/v1/models` 按 adapter.supports 过滤目录，`/v1/chat` 和 `/v1/generate` 通过 `resolveModel` 解析模型。
- `resolveModel` 反向遍历适配器，后加载的插件可覆盖内置实现；没有适配器时 chat 返回「模型不可用」，不再回退到硬编码构造。
- 移除了 `modelFactory` 旁路：生产与测试都走模型适配器注册表；测试通过 fake adapter plugin 注入模型。
- `builtinPlugins` 测试覆盖模型插件注册/卸载；`/v1/plugins` 诊断断言 `lane.model.openai-compatible`。
- 验证：287 个测试全过；plugin/kernel/web/web-test/desktop tsc、lint、`build:main`、`build:app` 通过。
