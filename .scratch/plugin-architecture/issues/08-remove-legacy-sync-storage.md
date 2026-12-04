# 08: 移除旧同步存储 API（contract）

**What to build:** 所有存储调用点迁移完成后，删除旧的同步 db 导出和直接的 `node:sqlite` 内核路径，让 SQLite 提供者成为唯一存储实现。全量测试通过，行为不变。

**Blocked by:** 07（存储调用点迁移）

**Status:** done

- [x] 旧同步 db 导出不再被内核、测试或脚本引用
- [x] `node:sqlite` 只在 SQLite 存储提供者内部出现
- [x] 会话、消息、压缩、标题、分页、错误映射行为保持不变
- [x] 存储契约测试和 `/v1/chat` 集成测试全部通过
- [x] 全量测试保持绿色

## Comments

- 2026-12-04 完成。同步存储实现从 `db.ts` 移到 SQLite provider 目录，改由 provider 独占引用；生产代码不再出现 `db.ts` / 旧同步导出。
- 删除 `db.test.ts`；会话/消息/游标/merge/replace/meta 行为由 18 个存储契约测试覆盖。e2e 的播种和断言改用 `openSqliteStorage`。
- `node:sqlite` 在生产代码里只出现在 SQLite provider 实现；e2e 仍用 `DatabaseSync` 安装 SQLite 触发器和标记归档，属于 provider 特定的测试 setup，不进入生产路径。
- 验证：285 个测试全过；plugin/kernel/web/web-test/desktop tsc、lint、`build:main`、`build:app` 通过。
