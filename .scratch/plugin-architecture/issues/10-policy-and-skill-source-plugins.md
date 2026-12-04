# 10: 权限策略与技能来源插件化

**What to build:** 把 `permissionMode` 迁移为内置策略插件，把本地 `~/.agents/skills` 抽象为内置技能来源。审批弹窗、允许/拒绝/切换完全权限、技能列表和保存行为保持不变。

**Blocked by:** 01（插件契约与宿主 MVP）

**Status:** ready-for-agent

- [ ] read-only / workspace / full 三档由策略插件实现，审批行为与现在一致
- [ ] 审批的允许、拒绝、切换完全权限和手机端限制不变
- [ ] 技能列表和保存走 SkillSource，本地技能目录行为不变
- [ ] 策略和技能来源都可以通过插件禁用/替换
- [ ] `/v1/chat` 审批路径和技能接口测试保持绿色
