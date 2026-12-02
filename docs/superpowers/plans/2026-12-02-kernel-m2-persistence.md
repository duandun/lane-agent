# Lane 内核 M2：持久化与历史 实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 让内核的会话/消息持久化到 SQLite，支持会话列表与消息分页、重命名/删除、旧 `opencode.db` 一次性迁移；重启后历史不丢。

**Architecture:** 新增 `packages/kernel/src/db.ts`（`node:sqlite` 的 `DatabaseSync`，自有 schema + 仓储函数），`server.ts` 的内存 `Map` 换成仓储 + 内存运行态（`running/abort`）；新增 `migrate.ts` 读取旧库映射为 `UIMessage`。运行时：production/tests 用 Node（Electron 45 / Node 26，`node:sqlite` 内置）；bun 无 `node:sqlite`，所以启动脚本改为 `bun build --target node` 后用 `node` 运行。

**Tech Stack:** `node:sqlite` · express · `ai@^7`（`UIMessage`）· zod · vitest（Node 26）

**Spec:** `docs/superpowers/specs/2026-12-01-kernel-replacement-design.md`（M2 里程碑）

## Global Constraints

- 消息存 `UIMessage`（JSON 列）；会话行只存展示/排序所需字段。
- 旧库迁移**一次性**（新库为空时执行），旧 `opencode.db` 不改写、不删除。
- 分页用游标（sessions 按 `updated` + `id`；messages 按 `seq`），limit 上限 200。
- 写操作（create/rename/delete/append）同步落盘；`running`/`abort` 仍是内存态。
- 中文注释；Prettier；TS strict；不 import `@opencode/*`。
- **bun 无 `node:sqlite`**：所有 DB 代码走 Node；`main.ts` 用 `bun build --target node` 产物 + `node` 运行。

## Review Focus

1. **SQL 注入与越界**：所有查询用参数绑定；sessionID/messageID 不拼进 SQL。
2. **分页边界**：空页、刚好 limit、游标指向已删除行、`archived` 过滤。
3. **迁移正确性**：旧库 user/assistant（text/reasoning/tool 三 part）映射完整；旧库缺失/损坏不影响启动；重复启动不重复导入。
4. **删除语义**：删除会话级联删除消息；重命名只改标题与 updated，不重排其他会话。
5. **并发写入**：同一会话不允许并发运行（沿用 409）；DB 写入顺序与事件流一致。

---

### Task 1: SQLite 仓储层

**Files:**
- Create: `packages/kernel/src/db.ts`
- Test: `packages/kernel/test/db.test.ts`

**Interfaces:**
- Produces（Task 2/3 依赖）:
  - `export type StoredSession = { id, location, title, createdAt, updatedAt, archived?: number }`
  - `export function openDatabase(path: string): Database`（`:memory:` 支持；建表/索引；`PRAGMA user_version`）
  - `createSession(db, { location, title }): StoredSession`
  - `getSession(db, id): StoredSession | undefined`
  - `listSessions(db, { limit, cursor?, archived? }): { data: StoredSession[]; next: string | null }`
  - `updateSessionTitle(db, id, title): StoredSession | undefined`
  - `deleteSession(db, id): boolean`
  - `appendMessage(db, sessionID, message: UIMessage): { seq: number }`
  - `listMessages(db, sessionID, { limit, cursor? }): { data: UIMessage[]; next: string | null }`（游标按 seq 倒序取页）
  - `countSessions(db): number`

- [ ] **Step 1: 写失败测试**：内存库建表；create/get/list 分页（3 条、limit 2 → next 非空，翻页不重复）；rename 只更新 title/updated；delete 级联（先 append 两条再删，`listMessages` 抛/返回空）；append 的 `seq` 单调；`archived` 过滤生效；非法 cursor 返回 400 语义（抛错或 `next=null`，按实现定并断言）。
- [ ] **Step 2: 跑测试确认失败**（`bun run test -- packages/kernel/test/db.test.ts`）。
- [ ] **Step 3: 实现 `db.ts`**：schema：
  ```sql
  session(id TEXT PRIMARY KEY, location TEXT NOT NULL, title TEXT NOT NULL,
          created INTEGER NOT NULL, updated INTEGER NOT NULL, archived INTEGER);
  message(id TEXT PRIMARY KEY, session_id TEXT NOT NULL REFERENCES session(id) ON DELETE CASCADE,
          seq INTEGER NOT NULL, data TEXT NOT NULL, created INTEGER NOT NULL,
          UNIQUE(session_id, seq));
  CREATE INDEX message_session_seq ON message(session_id, seq);
  ```
  `PRAGMA foreign_keys=ON`；游标 `base64(JSON)` 带版本字段；所有查询参数绑定。
- [ ] **Step 4: 跑测试通过；全量 `bun run test`、`npx tsc -p packages/kernel/tsconfig.json`。**
- [ ] **Step 5: Commit** `feat(kernel): SQLite 会话/消息仓储层`

---

### Task 2: server 接入持久化

**Files:**
- Modify: `packages/kernel/src/server.ts`、`packages/kernel/src/main.ts`
- Test: `packages/kernel/test/server.test.ts`、`packages/kernel/test/e2e.test.ts`

**Interfaces:**
- Consumes: Task 1 的仓储函数
- Produces: `LaneServerOptions` 增加 `databasePath: string`；会话/消息端点读写 DB；`/v1/sessions` 支持 `limit`/`cursor`/`archived`；`/v1/sessions/:id/messages` 支持 `limit`/`cursor`

- [ ] **Step 1: 写失败测试**：
  - 用临时 DB 文件起 server → `POST /v1/chat` 跑一轮 → 关闭 server → 用同一 DB 重新起 server → `GET /v1/sessions` 能看到会话、`GET messages` 能拿到本轮 user/assistant；重启前后 id 一致。
  - `DELETE /v1/sessions/:id` → 再查 404；消息行随之删除。
  - 分页：创建 3 个会话，`?limit=2` 返回 2 + `cursor.next`，第二页返回剩余 1。
  - `POST /v1/sessions/:id { title }` 重命名后重启仍生效。
- [ ] **Step 2: 运行确认失败。**
- [ ] **Step 3: 实现**：server 持有 `Database`；`Session` 只留 `{ info, running, abort }` 的运行态；`/v1/chat` 的会话查找/创建走 DB，成功结束把客户端消息历史 + assistant 写入 DB（按现状“客户端历史整体替换”语义：先删除该会话旧消息再按传入顺序 append，或按 seq 增量追加——实现需保证重启后消息完整且不重复）。
- [ ] **Step 4: 聚焦 + 全量测试、kernel/web tsc、`bun run build`。**
- [ ] **Step 5: 更新 `main.ts`**：`bun build packages/kernel/src/main.ts --target node --outfile dist/kernel.mjs` 后用 `node` 运行；DB 路径取 `LANE_DATA_DIR`（默认 `~/.local/share/lane`）。
- [ ] **Step 6: Commit** `feat(kernel): 会话与消息持久化到 SQLite`

---

### Task 3: 旧 opencode.db 一次性迁移

**Files:**
- Create: `packages/kernel/src/migrate.ts`
- Modify: `packages/kernel/src/server.ts`（启动时触发）、`packages/kernel/src/db.ts`（meta 标记）
- Test: `packages/kernel/test/migrate.test.ts`

**Interfaces:**
- Consumes: Task 1 仓储、旧库 schema（`session_v2`、`session_message`）
- Produces: `migrateLegacyDatabase(db, legacyPath): { sessions: number; messages: number } | null`（新库非空或旧库不存在时返回 null）

- [ ] **Step 1: 写失败测试**：在测试里用 `node:sqlite` 建一个最小旧库（建 `session_v2`/`session_message` 表，插 1 个会话 + user/assistant 消息，assistant 含 text/reasoning/tool 三种 part），调用迁移后断言：新库会话数/消息数正确、assistant parts 映射为 `text`/`reasoning`/`tool-<name>`、`seq` 顺序保持；再次调用返回 null 且不重复导入；旧库不存在返回 null。
- [ ] **Step 2: 运行确认失败。**
- [ ] **Step 3: 实现映射**：
  - 会话：`session_v2.id/title/directory/time_created/time_updated/time_archived` → `session`
  - 消息：仅 `type IN ('user','assistant')`；`data` JSON：user → `{ role:'user', parts:[{type:'text',text:data.text}] }`；assistant → `data.content` 的 `text`/`reasoning`/`tool`（`tool-<name>` + `toolCallId`/`state`/`input`/`output`）→ `parts`
  - 跳过 `system/model-switched/idle` 等控制行
  - meta 标记 `legacy_migrated_at`，第二次启动跳过
  - 旧库打开失败只记日志，不阻断启动
- [ ] **Step 4: 全量测试、tsc、build。**
- [ ] **Step 5: Commit** `feat(kernel): 旧 opencode.db 一次性迁移`

---

## 后续（M3）

渲染端接 `useChat`/`UIMessage.parts`、审批弹窗接 `addToolApprovalResponse`、模型/角色选择、trajectory、手机同步、Electron utilityProcess 内嵌内核、Windows 验收。
