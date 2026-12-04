# 06: 后台追问纠偏

**What to build:** 用户在运行中的会话里发送追问后立刻切走，追问仍然能送达当前 run；如果本轮在送达前结束，未送达的追问在本轮结束后作为普通消息补发。停止时未送达的追问回到输入框。

**Blocked by:** 01 (后台会话核心), 02 (按会话的配置与生命周期)

**Status:** done

- [x] pending steers、送达检测和结束兜底按会话保存在 store/manager 中，不依赖当前可见会话
- [x] 追问后切走，追问仍能在下一个 step 边界送达
- [x] 本轮结束仍未送达时，未送达追问合并成一条普通消息补发
- [x] 审批/表单暂停期间不执行追问兜底，避免打乱挂起的工具调用
- [x] 主动停止时未送达追问返回给输入框，不自动发送
- [x] 单测覆盖送达检测、结束兜底和停止清理；手工 e2e 覆盖“追问后切走”

## Comments

- 2026-12-04 完成。核心逻辑此前已在 `sessionStore` 落地：`pendingSteers` / `seenSteerIDs` 按会话保存，messages 回调里 `reconcileSteers` 检测 `steering-message` part，status 回调在 running 结束时 `flushSteers` 合并补发，`hasPendingInteraction` 拦住审批/表单挂起，`stop` 返回未送达文本。
- 单测新增：
  - 送达检测：steering-message 出现后待送达列表清空
  - 结束兜底：本轮结束仍未送达时，自动发出一条新的 `/v1/chat`，最后一条 user 消息包含追问
  - 审批挂起：结束时不补发，追问继续留在待送达列表
  - 主动停止：返回未送达文本并清空待送达
- 真机：发 glob + 1500 字任务，运行中追问「最后用一段英文做总结」，界面显示「已排队 1 条」后切到别的会话；后台跑完后，DB 的 assistant 消息里出现 `steering-message` part（文本为追问），最终文本确实以英文总结结尾，没有额外的补发 user 消息。
- 结束兜底、审批挂起和停止清理只做了单测，没有真机强制触发。
