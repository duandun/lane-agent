# 08: 移除旧同步存储 API（contract）

**What to build:** 所有存储调用点迁移完成后，删除旧的同步 db 导出和直接的 `node:sqlite` 内核路径，让 SQLite 提供者成为唯一存储实现。全量测试通过，行为不变。

**Blocked by:** 07（存储调用点迁移）

**Status:** ready-for-agent

- [ ] 旧同步 db 导出不再被内核、测试或脚本引用
- [ ] `node:sqlite` 只在 SQLite 存储提供者内部出现
- [ ] 会话、消息、压缩、标题、分页、错误映射行为保持不变
- [ ] 存储契约测试和 `/v1/chat` 集成测试全部通过
- [ ] 全量测试保持绿色
