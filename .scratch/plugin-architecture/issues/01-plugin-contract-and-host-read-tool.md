# 01: 插件契约与宿主 MVP（read 工具端到端）

**What to build:** 新增插件契约包和宿主，把 `read` 作为第一个内置工具插件注册进去；`/v1/chat` 仍能正常调用 `read`，诊断能看到插件、状态和注册项。用最小的垂直切片验证 manifest、Context、注册、卸载和失败回滚。

**Blocked by:** None (can start immediately)

**Status:** done

- [x] 契约包导出 manifest、PluginContext、注册表、disposer、事件、权限和 API 版本类型
- [x] 宿主能加载内置插件、校验 manifest/config/依赖，并暴露只读诊断（插件 id、版本、状态、注册项）
- [x] `read` 工具通过插件注册，`/v1/chat` 能调用并返回结果
- [x] 禁用/卸载插件后 `read` 从注册表消失，事件监听和注册项全部撤销
- [x] 重复注册、依赖缺失、版本不兼容、setup 失败都有明确错误，且失败插件不影响其他插件
- [x] 宿主生命周期与 read 的 `/v1/chat` 集成测试通过，现有测试保持绿色

## Comments

- 2026-12-04 完成。新增 `@lane/lane-plugin` 契约/宿主包；`read` 由内置插件注册，内核按请求解析插件工具并与内置默认工具合并；新增只读 `/v1/plugins` 诊断。
- 宿主支持 manifest/API 版本、配置 schema、依赖版本（`*`/精确/`^`/`~`）、重复插件 id、重复工具名、setup 失败逆序回滚、事件监听撤销、卸载、诊断快照。API 不兼容或配置失败会留下 failed 条目，重试会先清理旧条目。
- 异步 `setup` 当前明确拒绝并回滚（返回值是 Promise 时），避免静默半初始化；晚到的注册会因条目已 failed 被拒绝。异步加载留到后续 ticket 再设计。
- review 发现并修复：`requiresPermission` 审批配置改为基于合并后的工具列表，插件工具也会进入审批；dispose 幂等（校验失败不调用、setup 失败只调用一次）；不同插件注册同一事件函数时卸载互不影响；事件监听抛错不阻断其他监听。
- 验证：281 个测试全过；plugin/kernel/web tsc、lint、`build:main`、`build:app` 全过。新增 15 个宿主测试、2 个内核插件集成测试（插件工具调用、requiresPermission 审批）。
- 已知限制：`resolveTools` 中工具工厂抛错只记日志，诊断仍显示为已注册；`makeFileTools` 为 read 仍会构造整组文件工具（ticket 02 拆）。
