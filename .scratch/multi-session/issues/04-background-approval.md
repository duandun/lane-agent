# 04: 后台工具审批

**What to build:** 后台会话需要写文件或执行命令时，列表显示「待审批」；用户切回该会话看到原来的审批弹窗，允许或拒绝后该会话继续执行。系统不自动允许，也不自动拒绝。其他会话不受影响。

**Blocked by:** 03 (运行态与列表标记)

**Status:** done

- [x] runState 能从会话消息里识别等待审批的工具调用
- [x] 后台会话等待审批时列表显示「待审批」
- [x] 切回该会话后显示原有 PermissionModal，允许/拒绝按单次布尔处理
- [x] 审批回复后该会话自动补发下一轮 `/v1/chat`，不影响其他会话
- [x] 拒绝后该会话按现有失败/继续语义处理，不阻塞其他会话
- [x] 单测覆盖 hasApproval 推导；手工 e2e 覆盖“运行中切走 → 待审批 → 切回处理”

## Comments

- 2026-12-04 完成。`SessionRunState` 新增 `hasApproval`，`syncRunState` 用 `hasApprovalRequest(messages)` 从消息的 `approval-requested` part 推导；列表优先显示「待审批」，再退回运行中/错误/时间。
- 审批回复沿用 `replyApproval` → `chat.addToolApprovalResponse({ approved })`；每个会话的 Chat 自带 `sendAutomaticallyWhen`，回复后只补发该会话的下一轮。
- 真机两轮验证：第一轮已通过并执行 bash（DB 中 `tool-bash` 为 `output-available`、`approved: true`）；第二轮在审批到达前切到别的会话，列表显示「待审批」，切回出现 PermissionModal，点「允许本次」后弹窗消失、该会话进入「运行中」并最终变回「刚刚」，其他会话不受影响。
- 拒绝分支未单独真机验证，仍走原有单次布尔语义（`approved: false`），代码路径与允许相同。
- LRU 已保护待审批会话不被驱逐。
