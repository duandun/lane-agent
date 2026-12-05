# 02: 统一插件加载入口与本地模块来源

**What to build:** 内核提供唯一的启动期 `loadPlugins` 入口，同时支持插件实例和可信本地模块；`lane.json` 用 entries 声明模块、config 保存配置；嵌入方可以通过启动 API 传来源；单个来源失败只禁用它自己。端到端效果是一个本地插件模块提供的工具能被 agent 调用。

**Blocked by:** 01（manifest 多能力与注册表隔离）

**Status:** ready-for-agent

- [ ] `loadPlugins` 成为 server、profile、测试和嵌入方共用的唯一入口；实例来源与模块来源都能加载
- [ ] 模块来源只接受启动配置里的可信本地路径/包名；默认导出不是合法插件时只禁用该来源并记录原因
- [ ] `lane.json` 的 `plugins.entries` 声明模块，`plugins.config` 继续按插件 id 覆盖；两者不能混用，配置仍按全局 → 项目 → profile → runtime 合并并经 manifest schema 校验
- [ ] 加载顺序为 profile → entries → 运行期来源，依赖必须在之前加载；API 版本/依赖不满足时拒绝该插件并说明原因
- [ ] `/v1/plugins` 诊断列出每个来源的模块、状态和失败原因
- [ ] 测试用临时 fixture 模块验证加载、失败隔离、配置合并，不 mock 模块解析
