# 05: question 表单工具插件

**What to build:** 把 `question` 做成内置表单插件，保留服务端挂起、表单回复/取消、手机端回答和运行中追问兜底的行为；agent 工具装配通过注册表使用它。

**Blocked by:** 01（插件契约与宿主 MVP）

**Status:** done

- [x] question 通过插件注册，表单在服务端挂起并等待回复
- [x] 回答、取消、手机回传和流保持打开的语义不变
- [x] 表单挂起期间追问兜底不执行，原有行为保持
- [x] 禁用表单插件后 question 从工具列表消失，其他工具不受影响
- [x] `/v1/chat` 集成测试覆盖回答、取消和挂起路径

## Comments

- 2026-12-04 完成。新增 `lane.tool.question` 内置插件；`ToolRuntimeContext` 增加 `askForm`，`ToolRegistration.create` 允许返回 `undefined`，宿主会跳过当前上下文不可用的工具。
- question 插件只在同时有 `sessionID` 和 `askForm` 时解析出工具；`runChat` 移除了默认 question 构造，服务端通过 `toolResolver` 传入表单回调。
- 回答、取消、服务端挂起、手机回传和流保持打开的语义保持不变；现有 question 集成测试全部通过。
- `builtinPlugins` 测试覆盖“无 askForm 不解析、有 askForm 解析、卸载后消失”。
- 验证：287 个测试全过；plugin/kernel/web tsc、lint、`build:main`、`build:app` 通过。
