# 11: 视图协议、注册表与文件 diff 视图

**What to build:** 在共享协议里定义 `ViewDescriptor`，渲染端建立 kind → 组件的注册表和通用回退；把 write/edit 的文件 diff 作为第一个视图端到端迁入。消息历史重放时仍能渲染，未知/版本不兼容视图降级为文本或通用卡片。

**Blocked by:** 02（文件与搜索工具插件）

**Status:** ready-for-agent

- [ ] ViewDescriptor 有 kind、version、props、actions，并被 schema 校验
- [ ] 渲染端注册表按 kind 解析组件，未知 kind 回退为通用卡片/文本
- [ ] write/edit 的结果生成文件 diff 描述符，消息里持久化，历史重放可复现
- [ ] presenter 是纯函数，不做 I/O、不读取实时会话状态
- [ ] 文件 diff 的现有视觉和交互保持不变
- [ ] 视图解析、未知回退和历史回放的测试通过
