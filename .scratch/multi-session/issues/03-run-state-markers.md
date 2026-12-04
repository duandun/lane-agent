# 03: 运行态与列表标记

**What to build:** 左侧会话列表能看到哪些会话正在运行、哪些出错了；任意会话（包括后台会话）跑完后列表自动刷新标题和时间。运行中的会话不能删除，但可以重命名。

**Blocked by:** 01 (后台会话核心), 02 (按会话的配置与生命周期)

**Status:** done

- [x] 通过 Chat 的 messages（节流）、status、error 回调更新每个会话的 runState
- [x] 列表为 running 显示「运行中」，为 error 显示「错误」
- [x] 后台会话运行中切换到其他会话时，列表仍显示它的运行标记
- [x] 会话从 running 结束（完成/失败/审批挂起）时触发所属工作区会话列表刷新
- [x] 运行中的会话禁用「删除」，重命名保持可用
- [x] 运行态不写入持久化 store；刷新页面后不出现残留的运行标记
- [x] 单测覆盖 runStateOf、store 更新、运行结束事件

## Comments

- 2026-12-04 完成。`runPhaseOf` 统一把 Chat 状态映射成 idle/running/error；`useSessionMetas` 给列表提供所有会话的运行态；`useRunEnded` + `endedSessionIDs` 订阅「从 running 结束」，按会话的 location 刷新所属工作区列表。
- 列表：运行中用强调色圆点 +「运行中」替代时间，错误用「错误」；运行中的删除项 disabled，重命名保持可用。
- 真机冒烟（Electron）：A 跑 3000 字任务时切到 B，列表 A 行显示「运行中」；打开 A 的菜单，删除为 disabled、重命名可用；任务结束后仍停留在 B，A 行自动从「运行中」变回「刚刚」，列表已刷新；刷新页面后无残留运行标记。
- 单测新增：`runPhaseOf` 四种状态、ensure 初始 idle、`endedSessionIDs` 只报告 running→非 running。
