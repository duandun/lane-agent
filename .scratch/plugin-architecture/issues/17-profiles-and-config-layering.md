# 17: Profile 与配置分层

**What to build:** 引入 profile 和配置覆盖层，组合已经插件化的工具、模型、策略、技能、存储和视图；先落 `desktop-local`（与当前行为等价）、`headless` 和 `test`。诊断能看到每个 profile 加载了哪些插件。

**Blocked by:** 02、03、04、05、08、09、10、11、12、13、14、15、16

**Status:** ready-for-agent

- [ ] profile 声明插件列表和配置覆盖层，宿主按 profile 加载
- [ ] `desktop-local` 与当前桌面/浏览器本地行为等价
- [ ] `headless` 和 `test` 能组合不同插件集合并启动
- [ ] 配置按全局 → 项目 → profile → runtime patch 合并，插件配置先校验再合并
- [ ] 诊断输出每个 profile 的插件、状态和注册项
- [ ] 桌面手工 e2e 和宿主/profile 测试通过
