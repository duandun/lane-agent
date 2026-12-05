# 07: Domain 示例插件与集成验证

**What to build:** 提供一个同时声明 tool、view、domain 的示例插件包，通过 entries 加载；它的工具能执行，数据驱动视图按 surface 渲染并能回放；附带第三方插件作者文档。

**Blocked by:** 02（统一插件加载入口与本地模块来源）、04（视图契约：surface、propsSchema 与校验）、05（渲染端视图插件加载与宿主 UI kit）、06（插件资源服务、启动发现与结束态可见性）

**Status:** ready-for-agent

- [ ] 示例插件 manifest 同时声明 tool/view/domain，从 entries 加载，不依赖内建 profile
- [ ] 示例工具能被 agent 调用并产生视图描述符；视图按 surface 出现在卡片或活动组，刷新后可回放
- [ ] 文档说明 manifest、工具 present、视图定义、宿主 UI kit、禁止视图直接 I/O、可信本地代码边界
- [ ] 集成测试覆盖 entries 加载 → 工具执行 → 描述符落库 → 视图解析/回放
- [ ] 不需要 storage 插件；现有内建插件和 profile 的测试保持通过
