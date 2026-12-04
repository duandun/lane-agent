# 07: 存储调用点迁移（会话路由 + 聊天/压缩）

**What to build:** 把内核里所有会话/消息存储调用点迁移到 `SessionStore`：会话列表/创建/读取/改标题/删除，以及 `/v1/chat` 的消息读取、合并、替换、标题更新和压缩。HTTP 和聊天行为保持不变，调用点统一 `await`。

**Blocked by:** 06（存储契约与 SQLite 提供者）

**Status:** ready-for-agent

- [ ] 会话 HTTP 路由全部走 SessionStore，行为与改造前一致
- [ ] `/v1/chat` 的消息读取、mergeMessages、replaceMessages、标题更新和压缩走 SessionStore
- [ ] SQLite 提供者是默认实现，游标和错误到 400 的映射不变
- [ ] 直接 `node:sqlite` 的调用只存在于 SQLite 提供者内部
- [ ] `/v1/chat`、会话路由和压缩集成测试保持绿色
- [ ] 现有同步 db 导出暂时保留，供本 ticket 未覆盖的调用点使用
