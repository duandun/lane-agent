# 03: shell 工具插件（bash）

**What to build:** 把 `bash` 做成内置 shell 插件，保留工作目录、10 秒超时、非零退出码和审批行为；agent 工具装配通过注册表使用它。

**Blocked by:** 01（插件契约与宿主 MVP）

**Status:** done

- [x] bash 通过插件注册，命令仍在 workspace root 执行
- [x] 10 秒超时、非零退出码、stdout/stderr 行为不变
- [x] bash 的权限审批仍按 permissionMode 工作
- [x] 禁用 shell 插件后 bash 从工具列表消失，其他工具不受影响
- [x] `/v1/chat` 集成测试覆盖 bash 成功、失败和超时路径

## Comments

- 2026-12-04 完成。新增 `lane.tool.shell` 内置插件注册 `bash`；`runChat` 移除了 bash 的过渡默认，工具列表完全来自插件。
- 审批保持：bash 的 `requiresPermission` 为 true，workspace 模式仍需审批，full 模式直接执行；现有权限测试保持绿色。
- `runShell` 增加可配置 `timeoutMs`（默认仍是 10s），超时文案按实际时长输出；新增 50ms 超时的单元测试，避免全量测试等 10 秒。
- `/v1/chat` 集成测试覆盖 bash 成功（full 权限执行 echo）和非零退出码（exit 3 作为工具结果返回，不中断本轮）；超时路径由 `runShell` 单测覆盖。
- 测试辅助：server 测试加了 afterEach 关闭 HTTP server，减少累积端口/连接。全量 **285** 个测试通过；kernel/web tsc、lint、`build:main`、`build:app` 通过。
- 已知：全量测试在并行负载下偶发 5s 超时（已有压缩/流错误用例），单独或重跑均通过；与 shell 插件改动无关。
