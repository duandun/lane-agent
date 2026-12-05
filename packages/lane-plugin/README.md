# @lane/lane-plugin

插件契约与宿主：manifest、能力注册表、加载/依赖排序，以及工具、模型、策略、技能来源和存储 provider 接缝。

插件包自己的 `scripts/add-to-agent.mjs` 负责把构建产物写进 `lane.json`；内核在启动时加载，写入后需要重启桌面端或内核。

## 注册 helper

- `addPluginEntry` / `mergePluginEntries`：按 `module` 去重，后写入覆盖先写入。
- `parseLaneConfigText`：去 BOM、JSON 解析、要求根节点是对象。
- `PluginManifestSchema` / `PLUGIN_API_VERSION`：注册脚本和宿主共用同一份 manifest 校验与 API 版本。

示例的 add 脚本调用这些 helper，不再自己重写去重和校验规则。
