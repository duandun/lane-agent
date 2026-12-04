# 06: 存储契约与 SQLite 提供者（expand）

**What to build:** 新增异步 `SessionStore` / `StorageProvider` 契约，以及 SQLite 内置提供者和内存假实现；用同一套契约测试验证两者行为一致。现有同步 db 调用点保持不动，保证这一步可以独立合入。

**Blocked by:** 01（插件契约与宿主 MVP）

**Status:** ready-for-agent

- [ ] 契约包导出 StorageProvider、SessionStore、StoredSession、InvalidCursorError、MessageNotFoundError
- [ ] SQLite 提供者保留现有 schema、user_version、游标编码和排序行为
- [ ] 内存假实现通过同一套契约测试
- [ ] 契约测试覆盖会话 CRUD、分页、标题、删除、消息 seq/排序、merge/truncate、replace、非法游标、消息不存在、重开持久化、meta
- [ ] 契约全部异步，provider 初始化失败会关闭已打开资源并抛出
- [ ] 现有存储调用点未迁移，现有测试保持绿色
