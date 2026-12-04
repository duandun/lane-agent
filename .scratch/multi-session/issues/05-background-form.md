# 05: 后台提问表单

**What to build:** 后台会话通过 question 工具提问时，列表显示「待表单」；原运行保持挂起。用户切回后看到原来的问答组件，提交答案或取消后原运行继续。

**Blocked by:** 03 (运行态与列表标记)

**Status:** done

- [x] runState 能从会话消息里识别待回答的 question 表单
- [x] 后台会话等待表单时列表显示「待表单」，流保持打开而不是中止
- [x] 切回该会话后显示原有 QuestionPrompt
- [x] 提交答案或取消走现有表单回复接口，原运行继续
- [x] 不自动回答、不自动取消；其他会话不受影响
- [x] 单测覆盖 hasForm 推导；手工 e2e 覆盖“提问 → 切走 → 待表单 → 切回答”

## Comments

- 2026-12-04 完成。`SessionRunState` 新增 `hasForm`，`syncRunState` 用 `hasFormRequest(messages)` 识别 `question` 工具处于 `input-available` 的 part；`hasPendingInteraction` 改为复用审批/表单两个 helper。
- 列表状态优先级：待表单（`--info`）→ 待审批（`--warn`）→ 运行中 → 错误 → 时间。
- 真机：让模型用 question 工具问「喜欢哪种颜色」，选项红/蓝/绿；切到「你好啊」后后台行显示「待表单」，当前会话不出现表单；切回后出现 QuestionPrompt，点「红」后表单消失，列表变回「刚刚」，最终回复「你选择了红色」。期间流一直保持打开，回答后才结束。
- 取消分支未单独真机验证，走同一个表单回复接口的 `cancel: true`。
