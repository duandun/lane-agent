# @lane/lane-views

内置视图目录：presenter、`kind/version/surface/propsSchema` 和 `viewsOfTool` 统一入口。

- `@lane/lane-protocol` 只保留线协议：`ViewDescriptorSchema`、props schemas 和 `viewKey`。
- 内核工具的 `present` 与渲染端 `liveViews` 都从 `viewsOfTool` 取描述符，避免两份 presenter。
- `question` / `approval` 标记为 `live: false`，只在挂起或事件时生成。
