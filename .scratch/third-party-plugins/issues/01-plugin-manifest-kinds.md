# 01: 插件 manifest 多能力与注册表隔离

**What to build:** 一个插件包可以同时声明 tool / view / domain 等多个能力；宿主只向插件暴露它声明允许的注册表；内建插件与 profile 迁移后行为不变，诊断能看到每个插件的 kinds。

**Blocked by:** None (can start immediately)

**Status:** done

- [x] manifest 只接受 `kinds: PluginKind[]`（至少一个）；空数组和只有 `kind` 的旧形状都被拒绝
- [x] 声明 tool+view+domain 的插件可以同时注册工具和视图；只声明 tool 的插件注册模型/存储会得到明确错误，且不会影响其他插件加载
- [x] 内建插件、desktop-local/headless/test profile 全部迁移到 `kinds`，现有行为和插件顺序不变
- [x] `/v1/plugins` 快照包含每个插件的 kinds
- [x] 单元测试覆盖多 kinds、能力隔离、空 kinds、kind-only 拒绝；现有 host/profile 测试通过
