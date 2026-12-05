# @lane/lane-plugin

插件契约与宿主：manifest、能力注册表、加载/依赖排序，以及工具、模型、策略、技能来源和存储 provider 接缝。

插件包自己的 `scripts/add-to-agent.mjs` 负责把构建产物写进 `lane.json`；内核在启动时加载，写入后需要重启桌面端或内核。
