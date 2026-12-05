# 04: 视图契约：surface、propsSchema 与校验

**What to build:** 视图 kind 由内核插件注册为带 version、surface 和 propsSchema 的定义；描述符在落库前校验；渲染端用 surface 决定卡片还是活动组；未知/不兼容/非法视图回退通用卡片。内建视图的分类和外观保持不变。

**Blocked by:** 01（manifest 多能力与注册表隔离）、02（统一插件加载入口与本地模块来源）

**Status:** ready-for-agent

- [ ] 内核视图定义包含 kind/version/surface/propsSchema，插件可以注册；重复 kind/version 有明确错误
- [ ] 工具描述符写入消息前校验 kind 已注册、version 匹配、props 通过 schema；不合法只跳过该视图，不影响本轮消息和其他视图
- [ ] 渲染端注册表带 surface/propsSchema；删除写死的活动组 kind 列表，分类完全来自定义，未知 kind 默认卡片
- [ ] 内建视图迁移：file-diff/question/approval 是 card，terminal/search/web 是 activity，现有视觉效果不变
- [ ] 历史回放时坏描述符降级为通用卡片/文本，不白屏
- [ ] `/v1/plugins` 诊断输出视图的 kind/version/surface
- [ ] 测试覆盖合法/非法描述符、surface 分类、版本不匹配回退
