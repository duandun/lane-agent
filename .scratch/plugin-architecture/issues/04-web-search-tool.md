# 04: web 搜索工具插件（web_search）

**What to build:** 把 `web_search` 做成内置 web 插件，保留 Exa / DeepSeek Search / 匿名免费层的选择逻辑和错误行为；agent 工具装配通过注册表使用它。

**Blocked by:** 01（插件契约与宿主 MVP）

**Status:** ready-for-agent

- [ ] web_search 通过插件注册，搜索后端选择逻辑不变
- [ ] Exa、DeepSeek 和匿名免费层的错误/返回结构保持现有行为
- [ ] 禁用 web 插件后 web_search 从工具列表消失，其他工具不受影响
- [ ] `/v1/chat` 或工具级测试覆盖三种搜索后端与失败路径
