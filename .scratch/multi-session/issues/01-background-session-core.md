# 01: 后台会话核心（Zustand store + Chat adapter + 切换不中断）

**What to build:** 用户在一个会话运行中切到另一个会话，原会话继续在后台运行；切回能看到已经生成的内容。运行中新建会话、切换工作区都不会打断已有运行。切换会话时清空当前草稿、已选技能和附件。断开连接或更换内核凭据时，所有后台 Chat 停止并清理。

采用“外部 Chat + 当前会话一个 useChat({ chat })”的多 chat 模式：每个会话有一个常驻 AI SDK Chat，React 只订阅当前可见的那个；Chat 实例放在非响应式持有结构里。

**Blocked by:** None (can start immediately)

**Status:** done

- [x] 每个连接持有一个 zustand store，保存会话元数据、运行态和 activeSessionID；组件用 selector 订阅
- [x] 每个会话一个常驻外部 Chat，当前会话通过 useChat({ chat }) 订阅；切走只换订阅对象，不停止旧流
- [x] 运行中切换到另一个会话、新建会话、跨工作区切换都不会中断已有运行
- [x] 切回运行中的会话能看到实时内容；切回空闲会话能直接看到缓存消息
- [x] 切换会话时草稿、已选技能、附件被清空
- [x] 同一会话重复发送仍返回 409，不出现并发流
- [x] 断开连接/更换凭据时停止所有 Chat 并清空 store
- [x] 内核新增双 session 并发回归测试：两个会话同时流式、同一会话第二次请求 409
- [x] store/adapter 单测：ensure 返回同一 Chat、dispose 后清理、后台会话不受当前订阅切换影响

## Comments

- 2026-12-04 完成。实现位于 `sessionStore.ts`、`useSessionChats.ts`、`useLaneSession.ts`、`Chat.tsx`、`App.tsx`、`SessionList.tsx`；内核并发回归测试在 `packages/kernel/test/server.test.ts`。
- 真机冒烟（Electron）：长任务运行中切到另一个会话，切回后内容已在后台完成；运行中跨工作区切换并在另一工作区新建会话，原会话继续并完成；切换会话清空草稿。
- 单测补齐：后台 Chat 在 active 切换后保持不变；`disposeAll` 清空所有会话。断开/换凭据仍以 `App` 的 `baseUrl|token` key + `disposeAll` 路径覆盖，未做真机断连。
- 运行态列表标记（03）、按会话模型/权限（02）不在本 ticket。
- 冒烟残留：两个 `请详细写一篇…` 测试会话，以及 `story-book-test` 下的空「新会话」；删除操作被权限分类器拦截，留给用户手动处理。
