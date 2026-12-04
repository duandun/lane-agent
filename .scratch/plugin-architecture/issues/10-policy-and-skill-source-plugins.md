# 10: 权限策略与技能来源插件化

**What to build:** 把 `permissionMode` 迁移为内置策略插件，把本地 `~/.agents/skills` 抽象为内置技能来源。审批弹窗、允许/拒绝/切换完全权限、技能列表和保存行为保持不变。

**Blocked by:** 01（插件契约与宿主 MVP）

**Status:** done

- [x] read-only / workspace / full 三档由策略插件实现，审批行为与现在一致
- [x] 审批的允许、拒绝、切换完全权限和手机端限制不变
- [x] 技能列表和保存走 SkillSource，本地技能目录行为不变
- [x] 策略和技能来源都可以通过插件禁用/替换
- [x] `/v1/chat` 审批路径和技能接口测试保持绿色

## Comments

- 2026-12-04 完成。新增 `ApprovalPolicy` 和 `permissionModePolicy`，内置 `lane.policy.permission-mode` 插件；agent 改为接收 `requiresApproval(tool)`，server 按当前 permissionMode 用策略构建审批判定。没有策略时按工具的 requiresPermission 兜底（更保守）。
- 新增 `SkillSource` / `localSkillSource`，内置 `lane.skill.local` 插件；`/v1/skills` 列表和保存走来源，chat 通过 `resolveSkills` 回调解析技能正文。没有来源时非空技能请求返回「技能来源不可用」。
- 插件宿主新增 `policies()` / `skills()` 读取已加载定义；`/v1/plugins` 诊断断言两个内置插件。
- 审批弹窗、允许/拒绝/切换完全权限和手机端限制没有改渲染端逻辑；现有权限、技能和 chat 测试保持绿色。
- 验证：289 个测试全过；plugin/kernel/web/web-test/desktop tsc、lint、`build:main`、`build:app` 通过。
