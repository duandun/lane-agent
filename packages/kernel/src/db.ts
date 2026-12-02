import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import type { UIMessage } from 'ai';

/** 对外只暴露别名，调用方不需要直接引用 node:sqlite 的类型路径。 */
export type Database = DatabaseSync;

/** 会话行只存展示与排序需要的字段；archived 为 null 表示未归档。 */
export type StoredSession = {
  id: string;
  location: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  archived?: number;
};

/** 与 server 契约一致的单页上限，避免 count/limit 被无限放大。 */
const MAX_LIMIT = 200;

const SCHEMA = `
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS session (
  id TEXT PRIMARY KEY,
  location TEXT NOT NULL,
  title TEXT NOT NULL,
  created INTEGER NOT NULL,
  updated INTEGER NOT NULL,
  archived INTEGER
);

CREATE TABLE IF NOT EXISTS message (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES session(id) ON DELETE CASCADE,
  seq INTEGER NOT NULL,
  data TEXT NOT NULL,
  created INTEGER NOT NULL,
  UNIQUE(session_id, seq)
);

CREATE INDEX IF NOT EXISTS message_session_seq ON message(session_id, seq);
CREATE INDEX IF NOT EXISTS session_location_updated ON session(location, updated);

CREATE TABLE IF NOT EXISTS meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
`;

/** session 游标按 (updated, id) 倒序定位；message 游标只按 seq。 */
type SessionCursor = { v: 1; updated: number; id: string };
type MessageCursor = { v: 1; seq: number };

/** 游标统一是 base64(JSON)，带 v 版本字段，方便以后换分页键。 */
function encodeCursor(value: SessionCursor | MessageCursor): string {
  return Buffer.from(JSON.stringify(value), 'utf8').toString('base64');
}

/** 游标格式非法；server 层据此映射为 400，而不是字符串匹配错误文案。 */
export class InvalidCursorError extends Error {
  constructor() {
    super('非法的游标');
    this.name = 'InvalidCursorError';
  }
}

function decodeCursor<T>(raw: string, valid: (value: unknown) => value is T): T {
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(raw, 'base64').toString('utf8'));
  } catch {
    throw new InvalidCursorError();
  }
  if (!valid(parsed)) throw new InvalidCursorError();
  return parsed;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isSessionCursor(value: unknown): value is SessionCursor {
  return (
    isRecord(value) &&
    value.v === 1 &&
    typeof value.updated === 'number' &&
    typeof value.id === 'string'
  );
}

function isMessageCursor(value: unknown): value is MessageCursor {
  return isRecord(value) && value.v === 1 && typeof value.seq === 'number';
}

/** 缺省/非法 limit 收敛到 1..MAX_LIMIT，后续 SQL 才能安全绑定。 */
function normalizeLimit(limit: number): number {
  if (!Number.isFinite(limit)) return MAX_LIMIT;
  return Math.min(Math.max(Math.floor(limit), 1), MAX_LIMIT);
}

function toStoredSession(row: Record<string, unknown>): StoredSession {
  const session: StoredSession = {
    id: String(row.id),
    location: String(row.location),
    title: String(row.title),
    createdAt: Number(row.created),
    updatedAt: Number(row.updated),
  };
  if (row.archived !== null && row.archived !== undefined) {
    session.archived = Number(row.archived);
  }
  return session;
}

/** 打开（或新建）数据库并建表；:memory: 与文件路径都支持。 */
export function openDatabase(path: string): Database {
  const db = new DatabaseSync(path);
  db.exec(SCHEMA);
  // 只在全新/旧库（版本 0）标记为 v1，未来 v2 的库不会被悄悄降级。
  const version = Number(db.prepare('PRAGMA user_version').get()?.user_version ?? 0);
  if (version === 0) db.exec('PRAGMA user_version = 1');
  return db;
}

export function createSession(
  db: Database,
  input: { location: string; title: string }
): StoredSession {
  const id = randomUUID();
  const now = Date.now();
  db.prepare(
    'INSERT INTO session (id, location, title, created, updated, archived) VALUES (?, ?, ?, ?, ?, NULL)'
  ).run(id, input.location, input.title, now, now);
  return { id, location: input.location, title: input.title, createdAt: now, updatedAt: now };
}

export function getSession(db: Database, id: string): StoredSession | undefined {
  const row = db
    .prepare('SELECT id, location, title, created, updated, archived FROM session WHERE id = ?')
    .get(id);
  return row ? toStoredSession(row) : undefined;
}

export function listSessions(
  db: Database,
  options: { limit: number; cursor?: string; archived?: boolean; location?: string }
): { data: StoredSession[]; next: string | null } {
  const limit = normalizeLimit(options.limit);
  const where = [options.archived ? 'archived IS NOT NULL' : 'archived IS NULL'];
  const params: (string | number)[] = [];

  if (options.location) {
    where.push('location = ?');
    params.push(options.location);
  }

  if (options.cursor) {
    const cursor = decodeCursor(options.cursor, isSessionCursor);
    where.push('(updated < ? OR (updated = ? AND id < ?))');
    params.push(cursor.updated, cursor.updated, cursor.id);
  }

  const rows = db
    .prepare(
      `SELECT id, location, title, created, updated, archived FROM session WHERE ${where.join(
        ' AND '
      )} ORDER BY updated DESC, id DESC LIMIT ?`
    )
    .all(...params, limit + 1);

  const data = rows.slice(0, limit).map(toStoredSession);
  const last = data[data.length - 1];
  const next =
    rows.length > limit && last
      ? encodeCursor({ v: 1, updated: last.updatedAt, id: last.id })
      : null;
  return { data, next };
}

export function updateSessionTitle(
  db: Database,
  id: string,
  title: string
): StoredSession | undefined {
  const result = db
    .prepare('UPDATE session SET title = ?, updated = MAX(?, updated + 1) WHERE id = ?')
    .run(title, Date.now(), id);
  if (Number(result.changes) === 0) return undefined;
  return getSession(db, id);
}

export function deleteSession(db: Database, id: string): boolean {
  const result = db.prepare('DELETE FROM session WHERE id = ?').run(id);
  return Number(result.changes) > 0;
}

/** seq 由当前会话最大序号 +1 得出，UNIQUE(session_id, seq) 兜住并发写入。 */
export function appendMessage(
  db: Database,
  sessionID: string,
  message: UIMessage
): { seq: number } {
  const stamp = Date.now();
  db.exec('BEGIN');
  try {
    const row = db
      .prepare('SELECT COALESCE(MAX(seq), 0) + 1 AS seq FROM message WHERE session_id = ?')
      .get(sessionID);
    const seq = Number(row?.seq ?? 1);
    db.prepare(
      'INSERT INTO message (id, session_id, seq, data, created) VALUES (?, ?, ?, ?, ?)'
    ).run(message.id, sessionID, seq, JSON.stringify(message), stamp);
    // updated 始终递增，保证会话列表排序在快速连续写入时也稳定。
    db.prepare('UPDATE session SET updated = MAX(?, updated + 1) WHERE id = ?').run(
      stamp,
      sessionID
    );
    db.exec('COMMIT');
    return { seq };
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

/**
 * 整段替换会话消息：seq 按数组顺序为 1..n。
 * /v1/chat 每轮收到完整历史，配合 running 409 锁，这是唯一的写入语义。
 */
export function replaceMessages(db: Database, sessionID: string, messages: UIMessage[]): void {
  const stamp = Date.now();
  db.exec('BEGIN');
  try {
    db.prepare('DELETE FROM message WHERE session_id = ?').run(sessionID);
    const insert = db.prepare(
      'INSERT INTO message (id, session_id, seq, data, created) VALUES (?, ?, ?, ?, ?)'
    );
    messages.forEach((message, index) => {
      insert.run(message.id, sessionID, index + 1, JSON.stringify(message), stamp);
    });
    db.prepare('UPDATE session SET updated = MAX(?, updated + 1) WHERE id = ?').run(
      stamp,
      sessionID
    );
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

export class MessageNotFoundError extends Error {
  constructor(id: string) {
    super(`消息不存在：${id}`);
    this.name = 'MessageNotFoundError';
  }
}

/** 给缺 metadata.created 的消息补上落库时间；`force` 时用服务端时间覆盖。 */
function withCreated(message: UIMessage, created: number, force = false): UIMessage {
  const metadata = isRecord(message.metadata) ? message.metadata : {};
  return {
    ...message,
    metadata: {
      ...metadata,
      created: force || typeof metadata.created !== 'number' ? created : metadata.created,
    },
  };
}

/**
 * 按 id 合并消息：已存在的更新 data，新消息追加；未出现在数组里的旧行保留。
 * `truncateAfter` 用于重新生成，删除该消息之后的全部行。
 */
export function mergeMessages(
  db: Database,
  sessionID: string,
  messages: UIMessage[],
  options: { truncateAfter?: string; authoritativeMetadata?: boolean } = {}
): void {
  const stamp = Date.now();
  db.exec('BEGIN');
  try {
    if (options.truncateAfter) {
      const row = db
        .prepare('SELECT seq FROM message WHERE session_id = ? AND id = ?')
        .get(sessionID, options.truncateAfter);
      if (!row) throw new MessageNotFoundError(options.truncateAfter);
      db.prepare('DELETE FROM message WHERE session_id = ? AND seq > ?').run(
        sessionID,
        Number(row.seq)
      );
    }

    const find = db.prepare('SELECT seq, data, created FROM message WHERE session_id = ? AND id = ?');
    const insert = db.prepare(
      'INSERT INTO message (id, session_id, seq, data, created) VALUES (?, ?, ?, ?, ?)'
    );
    const update = db.prepare('UPDATE message SET data = ? WHERE session_id = ? AND id = ?');
    let nextSeq = Number(
      db
        .prepare('SELECT COALESCE(MAX(seq), 0) + 1 AS seq FROM message WHERE session_id = ?')
        .get(sessionID)?.seq ?? 1
    );

    for (const message of messages) {
      const existing = find.get(sessionID, message.id);
      if (existing) {
        const created = Number(existing.created);
        const prev = JSON.parse(String(existing.data)) as UIMessage;
        const merged = withCreated(message, created, true);
        if (!options.authoritativeMetadata && isRecord(prev.metadata)) {
          const metadata = { ...(merged.metadata as Record<string, unknown>) };
          for (const key of ['created', 'steps', 'context', 'compaction', 'output', 'error']) {
            if (prev.metadata[key] !== undefined) metadata[key] = prev.metadata[key];
          }
          merged.metadata = metadata;
        }
        update.run(JSON.stringify(merged), sessionID, message.id);
      } else {
        insert.run(
          message.id,
          sessionID,
          nextSeq++,
          JSON.stringify(withCreated(message, stamp, true)),
          stamp
        );
      }
    }
    db.prepare('UPDATE session SET updated = MAX(?, updated + 1) WHERE id = ?').run(
      stamp,
      sessionID
    );
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

export function listAllMessages(db: Database, sessionID: string): UIMessage[] {
  const rows = db
    .prepare('SELECT data, created FROM message WHERE session_id = ? ORDER BY seq ASC')
    .all(sessionID);
  return rows.map((row) =>
    withCreated(JSON.parse(String(row.data)) as UIMessage, Number(row.created))
  );
}

export function listMessages(
  db: Database,
  sessionID: string,
  options: { limit: number; cursor?: string }
): { data: UIMessage[]; next: string | null } {
  const limit = normalizeLimit(options.limit);
  const where = ['session_id = ?'];
  const params: (string | number)[] = [sessionID];

  if (options.cursor) {
    const cursor = decodeCursor(options.cursor, isMessageCursor);
    where.push('seq < ?');
    params.push(cursor.seq);
  }

  const rows = db
    .prepare(
      `SELECT seq, data, created FROM message WHERE ${where.join(' AND ')} ORDER BY seq DESC LIMIT ?`
    )
    .all(...params, limit + 1);

  const data = rows
    .slice(0, limit)
    .map((row) => withCreated(JSON.parse(String(row.data)) as UIMessage, Number(row.created)));
  const last = rows[limit - 1];
  return {
    data,
    next: rows.length > limit && last ? encodeCursor({ v: 1, seq: Number(last.seq) }) : null,
  };
}

export function countSessions(db: Database): number {
  const row = db.prepare('SELECT COUNT(*) AS n FROM session').get();
  return Number(row?.n ?? 0);
}

/** 键值元数据，Task 3 用于记录旧库迁移是否已执行。 */
export function getMeta(db: Database, key: string): string | undefined {
  const row = db.prepare('SELECT value FROM meta WHERE key = ?').get(key);
  return row ? String(row.value) : undefined;
}

export function setMeta(db: Database, key: string, value: string): void {
  db.prepare(
    'INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
  ).run(key, value);
}
