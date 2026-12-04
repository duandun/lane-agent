# 14: Web 视图

**What to build:** 把 web_search 的结构化结果迁入视图注册表：来源列表、标题、URL 和摘要展示保持不变；未知视图回退为通用卡片。

**Blocked by:** 11（视图协议与文件 diff）、04（web 搜索工具插件）

**Status:** ready-for-agent

- [ ] web_search 结果生成 Web 视图，来源和摘要与现在一致
- [ ] 搜索失败或空结果有可读展示
- [ ] 视图缺失或解析失败时回退为通用卡片/文本
- [ ] Web 视图的解析与回放测试通过
