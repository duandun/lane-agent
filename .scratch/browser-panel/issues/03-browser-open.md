# 03: 打开页面：browser_open 与自动开面板

**What to build:** 内核在拿到桥配置时注册浏览器工具插件，并提供 `browser_open`。面板没打开时，agent 调用它会让桌面端自动打开面板、等待占位块回报 bounds，然后加载 URL；面板已打开时直接导航。没有桥配置（例如手动 CLI 启动内核）时不注册任何浏览器工具。

**Blocked by:** 01、02

**Status:** ready-for-agent

- [ ] 内嵌内核的启动消息可以携带可选的桥地址和 token；手动 CLI 启动时不注册浏览器工具
- [ ] `browser_open` 只接受 http(s)，非法 URL 返回清晰错误
- [ ] 面板关闭时调用工具会自动打开面板并加载页面；面板已打开时直接导航
- [ ] `no-window`、`no-panel`、`no-bounds`、`bridge-unreachable` 都映射为清晰、可恢复的工具错误
- [ ] 集成测试用真实桥和假 target 验证工具注册、命令载荷和响应映射；没有桥配置时工具不存在
- [ ] 手动验收：对 agent 说「打开 example.com」，面板出现并显示页面
