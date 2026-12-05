# 02: 浏览器桥：loopback 命令服务与 BrowserTarget

**What to build:** Electron 主进程里出现一个只监听 127.0.0.1 的命令桥：随机端口、bearer token、命令白名单、串行队列、超时、请求体上限和固定错误码。桥通过注入的 `BrowserTarget` 执行真正操作；Electron 适配器在本票内只实现「当前视图的加载、URL/标题读取、没有面板时返回明确错误」。agent 工具本票还不接入。

**Blocked by:** 01

**Status:** ready-for-agent

- [ ] 桥只监听 127.0.0.1 的随机端口，使用随机 token；token 只进入主进程和内核启动消息，不写日志
- [ ] 单端点接收命令，拒绝错误 token、未知命令、非法请求体和超过 256KB 的请求，响应不包含异常堆栈
- [ ] 命令串行执行；`open` 超时 30 秒，其余 15 秒
- [ ] 错误码固定为 `no-window`、`no-panel`、`no-bounds`、`stale-ref`、`debugger-busy`、`bridge-unreachable`、`invalid-url`、`blocked-field`、`timeout`
- [ ] `BrowserTarget` 是唯一新接缝；用假 target 起真实 HTTP server 的集成测试覆盖鉴权、白名单、串行化、超时和错误映射
- [ ] Electron 适配器能加载 URL、读取当前 URL/标题；没有视图时返回 `no-panel`
- [ ] 目标尚未实现的命令返回明确错误，不让桥或主进程崩溃
- [ ] 应用退出时桥随主进程关闭，不留下监听端口
