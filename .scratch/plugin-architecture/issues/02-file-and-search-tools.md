# 02: 文件与搜索工具插件（write/edit/grep/glob）

**What to build:** 把 `read` 所在的内置文件插件扩展为包含 write/edit，并新增 grep/glob 搜索插件；agent 工具装配改为消费注册表。工具输入输出、审批、错误和结果保持与现在一致。

**Blocked by:** 01（插件契约与宿主 MVP）

**Status:** done

- [x] write/edit 通过文件插件注册，read 仍可用
- [x] grep/glob 通过搜索插件注册，匹配结果和忽略规则不变
- [x] write/edit 的权限审批仍按 read-only / workspace / full 工作
- [x] 工具装配只从注册表读取，不再硬编码文件/搜索工具
- [x] 禁用任一插件后对应工具从模型工具列表消失，其他工具不受影响
- [x] `/v1/chat` 集成测试覆盖 read/write/edit/grep/glob，现有测试保持绿色

## Comments

- 2026-12-04 完成。内置 `lane.tool.fs` 注册 read/write/edit，`lane.tool.search` 注册 grep/glob；`/v1/chat` 的工具装配不再构造文件/搜索默认工具，文件工具改由插件解析。
- `bash` 还没插件化（ticket 03），暂时在 `runChat` 保留过渡默认，避免工具列表断档；ticket 03 会移除。
- 权限审批继续走合并后的工具表，write/edit 仍按 read-only / workspace / full 触发审批；`builtinPlugins` 测试覆盖插件注册/卸载和 requiresPermission。
- 验证：282 个测试全过；kernel/web tsc、lint、`build:main`、`build:app` 通过。新增 `builtinPlugins` 测试，`/v1/plugins` 诊断断言文件/搜索插件的工具列表。
- 已知限制：每个工具工厂都会调用一次 `makeFileTools(root)`，一次请求会重复构造文件工具；等 ticket 03 拆 shell 时可以一起优化成按 root 缓存或改成一次返回多工具。
