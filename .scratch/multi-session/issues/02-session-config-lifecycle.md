# 02: 按会话的配置与生命周期

**What to build:** 模型、权限模式、角色选择按会话保存，切回时恢复，后台任务使用该会话自己的配置。新建会话从当前全局默认的模型和权限初始化。推理强度继续跟随 `lane.json` 的模型配置，不按会话覆盖。空闲会话切回直接复用缓存；首次打开只拉一次第一页，更早消息可以继续分页；重新生成的 truncateAfter 只生效一次；空闲条目超过上限时按 LRU 驱逐。

**Blocked by:** 01 (后台会话核心)

**Status:** done

- [x] 每个会话条目保存 agentID、model、permissionMode、request（skills/truncateAfter）、olderCursor、pendingSteers、runState 和 hydrated/loadingOlder
- [x] 当前会话的 ModelPicker、权限下拉、AgentPicker 读写当前会话条目；发请求使用当前条目的模型、权限和角色
- [x] 新建会话从当前全局默认模型和权限初始化
- [x] 推理强度仍由模型配置决定，切换会话不改变它
- [x] 首次打开会话只拉一次第一页；切回已 hydrated 的空闲会话不重新拉取
- [x] older cursor 分页按会话保存，加载更早消息只影响当前会话
- [x] 重新生成使用的 truncateAfter 在 transport 读取后清空，审批补发不会再次截断
- [x] 空闲条目按 LRU 保留约 20 个，有审批/表单/待送达追问的条目不驱逐
- [x] 单测覆盖按会话配置读取、hydrate 不覆盖运行中消息、一次性 truncateAfter

## Comments

- 2026-12-04 完成。`SessionMeta` 新增 `model` / `permissionMode`；`getRequest` 改为读当前会话条目（空值回退全局默认）；`ensure` 用全局默认初始化；`useLaneSession` 的 setter 同时写会话条目和全局默认；`ModelPicker` 改为受控组件，由 `Chat` 传入当前会话的模型。
- LRU：`setActive` 时按访问顺序驱逐空闲会话，上限 20；运行中/错误、待审批/待表单、有待送达追问、以及当前 active 的条目不驱逐。
- 真机冒烟（Electron）：会话 A（完全权限）切到 B，B 从全局默认初始化为完全权限；把 B 改成仅可查看后切回 A 仍是完全权限，再切回 B 仍是仅可查看。
- 单测新增：按会话模型/权限、新条目取全局默认、LRU 驱逐、待审批条目不驱逐、一次性 truncateAfter、运行中 hydrate 不拉取。
- 模型切换未真机验证（当前只有一个 `deepseek-flash` 模型），由 `getRequest`/`ModelPicker` 的代码路径和单测覆盖。
