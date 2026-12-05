# 05: 页面操作：browser_click、browser_type 与审批

**What to build:** agent 能按快照 ref 点击按钮/链接、填写输入框并可选提交。动作使用 CDP 真实输入事件，完成后等待一段可配置时间并自动返回新快照。点击和输入在 read-only/workspace 模式下逐次审批，full 模式免审批；密码框和文件框不允许 agent 操作。

**Blocked by:** 04

**Status:** ready-for-agent

- [ ] 点击按 ref 解析元素，必要时滚动到可视区，用真实鼠标按下/抬起事件触发
- [ ] 输入聚焦元素、替换已有内容，可选发送回车提交；输入文本上限 10,000 字符
- [ ] 密码框和文件框被拒绝，返回 `blocked-field`，并提示用户手动完成
- [ ] 动作完成后等待 `waitMs`（默认 500ms，上限 5000ms）再返回新快照
- [ ] ref 过期返回 `stale-ref`，提示重新快照；导航或动作超时返回 `timeout` 且面板仍可用
- [ ] 点击/输入的 `requiresPermission` 为 true：read-only/workspace 逐次审批，full 免审批
- [ ] 审批信息包含页面域名、元素文案和将填入的文本（可用时）
- [ ] 测试覆盖审批标志、三档权限、错误码和输入上限；手动验收：在本地表单页填写并提交，审批后生效
