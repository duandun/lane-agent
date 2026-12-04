# 06: 存储契约与 SQLite 提供者（expand）

**What to build:** 新增异步 `SessionStore` / `StorageProvider` 契约，以及 SQLite 内置提供者和内存假实现；用同一套契约测试验证两者行为一致。现有同步 db 调用点保持不动，保证这一步可以独立合入。

**Blocked by:** 01（插件契约与宿主 MVP）

**Status:** done

- [x] 契约包导出 StorageProvider、SessionStore、StoredSession、InvalidCursorError、MessageNotFoundError
- [x] SQLite 提供者保留现有 schema、user_version、游标编码和排序行为
- [x] 内存假实现通过同一套契约测试
- [x] 契约测试覆盖会话 CRUD、分页、标题、删除、消息 seq/排序、merge/truncate、replace、非法游标、消息不存在、重开持久化、meta
- [x] 契约全部异步，provider 初始化失败会关闭已打开资源并抛出
- [x] 现有存储调用点未迁移，现有测试保持绿色

## Comments

- 2026-12-04 完成。`@lane/lane-plugin` 新增 `storage.ts`：`StorageProvider`、`SessionStore`、`StoredSession`（zod schema）、`InvalidCursorError`、`MessageNotFoundError`；`db.ts` 改为复用契约里的两个错误类和 `StoredSession`，保持错误身份一致。
- 新增 SQLite provider（`openSqliteStorage` / `sqliteStorageProvider`），内部包装现有同步 db 函数，异步边界不影响当前调用点；`openDatabase` 初始化失败会关闭数据库句柄再抛出。
- 新增内存假实现，和 SQLite 跑同一套 18 个契约测试：CRUD、分页、消息 seq/排序、merge/truncate/metadata 保留、replace、非法游标、消息不存在、meta、重开持久化（SQLite）。
- 现有 server/agent 仍然直接调用同步 db 函数，未迁移；全量 **305** 个测试通过。plugin/kernel/web tsc、lint、`build:main`、`build:app` 通过。
