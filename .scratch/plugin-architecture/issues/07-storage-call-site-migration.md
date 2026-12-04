# 07: 存储调用点迁移（会话路由 + 聊天/压缩）

**What to build:** 把内核里所有会话/消息存储调用点迁移到 `SessionStore`：会话列表/创建/读取/改标题/删除，以及 `/v1/chat` 的消息读取、合并、替换、标题更新和压缩。HTTP 和聊天行为保持不变，调用点统一 `await`。

**Blocked by:** 06（存储契约与 SQLite 提供者）

**Status:** done

- [x] 会话 HTTP 路由全部走 SessionStore，行为与改造前一致
- [x] `/v1/chat` 的消息读取、mergeMessages、replaceMessages、标题更新和压缩走 SessionStore
- [x] SQLite 提供者是默认实现，游标和错误到 400 的映射不变
- [x] 直接 `node:sqlite` 的调用只存在于 SQLite 提供者内部
- [x] `/v1/chat`、会话路由和压缩集成测试保持绿色
- [x] 现有同步 db 导出暂时保留，供本 ticket 未覆盖的调用点使用

## Comments

- 2026-12-04 完成。`createLaneServer` 改为 async，启动时 `openSqliteStorage`（沿用 `databasePath`）；会话路由、消息分页、chat 的 merge/listAll/title、压缩落库全部改为 `await store.*`。
- `createLaneServer` 的调用方同步改为 `await`：embedded-host、kernel server/config-api/e2e/skills 测试、web e2e。
- `persistHistory` 支持返回 Promise，压缩写回会等待存储完成，避免与后续流程竞态。
- 游标和契约错误改从 `@lane/lane-plugin` 导入；SQLite provider 仍抛同一错误类，server 的 400 映射不变。生产代码不再 import `./db`，`node:sqlite` 只出现在 SQLite provider 的实现模块里。
- 现有 db 测试和 e2e 仍直接使用同步 db 函数，留到 ticket 08 移除。
- 验证：305 个测试全过；plugin/kernel/web/web-test/desktop tsc、lint、`build:main`、`build:app` 通过。
