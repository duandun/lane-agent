# 03: Storage provider 接线

**What to build:** 存储提供者通过插件注册并由启动配置选中，内核通过选中的 provider 打开存储；没有显式配置时仍使用 SQLite；provider 初始化失败让内核启动失败而不是带半初始化状态运行。

**Blocked by:** 01（manifest 多能力与注册表隔离）、02（统一插件加载入口与本地模块来源）

**Status:** ready-for-agent

- [ ] 插件可以注册 StorageProvider，宿主提供带类型的注册与选择入口
- [ ] 启动时按 profile/配置选择唯一 provider 并打开 SessionStore；未配置时回退内置 SQLite，现有会话/消息行为不变
- [ ] provider 初始化失败会关闭已打开资源并让启动失败，错误信息包含 provider id 和原因
- [ ] 运行期不允许切换 provider；非法 id 在启动时明确报错
- [ ] `/v1/plugins` 诊断显示当前 storage id
- [ ] 测试覆盖 SQLite 默认路径、插件提供的 provider、初始化失败和非法 id
