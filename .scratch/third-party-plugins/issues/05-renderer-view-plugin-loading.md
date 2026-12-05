# 05: 渲染端视图插件加载与宿主 UI kit

**What to build:** 启动时加载第三方视图插件的单文件 ESM 入口，宿主注入 React 和受控 antd 组件；视图是纯数据驱动组件，注册进视图表后能在聊天里显示；单个插件或单个视图失败只影响自己。

**Blocked by:** 02（统一插件加载入口与本地模块来源）、04（视图契约：surface、propsSchema 与校验）

**Status:** ready-for-agent

- [ ] `loadViewPlugins` 在启动时加载 renderer ESM，调用插件 setup，把 kind/version/surface/propsSchema/render 注册进视图表
- [ ] 插件组件通过宿主注入的 React 和 antd 组件渲染，不打包自己的 React；不向组件暴露 session/token/fetch/工具句柄
- [ ] 宿主在渲染前用 `propsSchema` 校验 props；surface 决定卡片还是活动组
- [ ] 重复 kind/version、API 版本不兼容、模块加载失败只禁用该插件/视图；单个 render 抛错降级为通用卡片，不影响其他视图
- [ ] 一个 dev fixture 视图插件注册的 kind 能在聊天里显示（fixture 可由开发工具链提供，不要求生产资源路由）
- [ ] 测试通过渲染端 loader 纯接缝和临时 fixture ESM 验证注册、失败隔离、surface/schema；不引入 React 测试库
