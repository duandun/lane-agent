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
PRAGMA user_version = 1;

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

function decodeCursor<T>(raw: string, valid: (value: unknown) => value is T): T {
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(raw, 'base64').toString('utf8'));
  } catch {
    throw new Error('非法的游标');
  }
  if (!valid(parsed)) throw new Error('非法的游标');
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
  options: { limit: number; cursor?: string; archived?: boolean }
): { data: StoredSession[]; next: string | null } {
  const limit = normalizeLimit(options.limit);
  const where = [options.archived ? 'archived IS NOT NULL' : 'archived IS NULL'];
  const params: (string | number)[] = [];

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
    .prepare('UPDATE session SET title = ?, updated = ? WHERE id = ?')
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
  const row = db
    .prepare('SELECT COALESCE(MAX(seq), 0) + 1 AS seq FROM message WHERE session_id = ?')
    .get(sessionID);
  const seq = Number(row?.seq ?? 1);
  db.prepare('INSERT INTO message (id, session_id, seq, data, created) VALUES (?, ?, ?, ?, ?)').run(
    message.id,
    sessionID,
    seq,
    JSON.stringify(message),
    Date.now()
  );
  return { seq };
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
    .prepare(`SELECT seq, data FROM message WHERE ${where.join(' AND ')} ORDER BY seq DESC LIMIT ?`)
    .all(...params, limit + 1);

  const data = rows.slice(0, limit).map((row) => JSON.parse(String(row.data)) as UIMessage);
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
