import { DatabaseSync } from 'node:sqlite';
import type { UIMessage } from 'ai';
import { countSessions, getMeta, replaceMessages, setMeta, type Database } from './db';

/** 迁移结果：成功返回迁移的会话数与消息数，跳过/失败返回 null。 */
export type MigrateResult = { sessions: number; messages: number };

const MIGRATED_KEY = 'legacy_migrated_at';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/** 旧库 tool part 的 status → AI SDK UIToolInvocation 的 state。 */
function toToolState(status: unknown): 'input-available' | 'output-available' | 'output-error' {
  if (status === 'completed') return 'output-available';
  if (status === 'error') return 'output-error';
  return 'input-available'; // running 或未知：输入已就绪、等待输出
}

/** 旧库一条消息 data → 新库 UIMessage；坏行/空消息返回 null（跳过）。 */
function toUIMessage(id: string, type: string, data: unknown): UIMessage | null {
  if (!isRecord(data)) return null;
  if (type === 'user') {
    if (typeof data.text !== 'string') return null;
    return { id: `legacy:${id}`, role: 'user', parts: [{ type: 'text', text: data.text }] };
  }
  if (type !== 'assistant' || !Array.isArray(data.content)) return null;

  const parts: Record<string, unknown>[] = [];
  for (const item of data.content) {
    if (!isRecord(item)) continue;
    if (item.type === 'text' && typeof item.text === 'string') {
      parts.push({ type: 'text', text: item.text });
    } else if (item.type === 'reasoning' && typeof item.text === 'string') {
      parts.push({ type: 'reasoning', text: item.text });
    } else if (item.type === 'tool' && typeof item.id === 'string') {
      const name = typeof item.name === 'string' && item.name ? item.name : 'tool';
      const state = isRecord(item.state) ? item.state : {};
      const base = { type: `tool-${name}`, toolCallId: item.id, input: state.input };
      const status = toToolState(state.status);
      if (status === 'output-available') {
        parts.push({ ...base, state: 'output-available', output: state.content });
      } else if (status === 'output-error') {
        parts.push({
          ...base,
          state: 'output-error',
          errorText:
            typeof state.content === 'string' ? state.content : String(state.content ?? ''),
        });
      } else {
        parts.push({ ...base, state: 'input-available' });
      }
    }
  }
  if (parts.length === 0) return null;
  return { id: `legacy:${id}`, role: 'assistant', parts } as unknown as UIMessage;
}

/** 读旧库并写新库；缺表在读取阶段抛错，由调用方统一记日志。 */
function migrateFrom(db: Database, legacy: DatabaseSync): MigrateResult {
  // 读阶段：任何缺表/坏结构在此抛错，此时还没写任何数据。
  const sessionRows = legacy
    .prepare(
      'SELECT id, directory, title, time_created, time_updated, time_archived FROM session_v2'
    )
    .all();

  const sessions: { row: Record<string, unknown>; messages: UIMessage[] }[] = [];
  for (const row of sessionRows) {
    const messages: UIMessage[] = [];
    const messageRows = legacy
      .prepare('SELECT id, type, data FROM session_message WHERE session_id = ? ORDER BY seq ASC')
      .all(String(row.id));
    for (const m of messageRows) {
      const type = String(m.type);
      if (type !== 'user' && type !== 'assistant') continue; // 跳过控制行
      let data: unknown;
      try {
        data = JSON.parse(String(m.data));
      } catch {
        continue; // 坏 JSON 行跳过，其余继续
      }
      const message = toUIMessage(String(m.id), type, data);
      if (message) messages.push(message);
    }
    sessions.push({ row: row as Record<string, unknown>, messages });
  }

  // 写阶段：会话保 id/时间戳，消息整段替换。
  const insertSession = db.prepare(
    'INSERT INTO session (id, location, title, created, updated, archived) VALUES (?, ?, ?, ?, ?, ?)'
  );
  let messageCount = 0;
  for (const { row, messages } of sessions) {
    const created = Number(row.time_created ?? 0);
    const updated = Number(row.time_updated ?? created);
    insertSession.run(
      String(row.id),
      typeof row.directory === 'string' && row.directory ? row.directory : '',
      typeof row.title === 'string' && row.title ? row.title : '新会话',
      created,
      updated,
      row.time_archived === null || row.time_archived === undefined
        ? null
        : Number(row.time_archived)
    );
    replaceMessages(db, String(row.id), messages);
    // replaceMessages 会把 updated 抬到当前时间，这里还原旧库值，保持会话列表排序不变。
    db.prepare('UPDATE session SET updated = ? WHERE id = ?').run(updated, String(row.id));
    messageCount += messages.length;
  }
  return { sessions: sessions.length, messages: messageCount };
}

/**
 * 一次性把旧 opencode.db 的会话/消息迁入新库。
 * 新库非空或已打过标记时跳过；旧库只读打开，任何失败只记日志、不阻断启动。
 */
export function migrateLegacyDatabase(db: Database, legacyPath: string): MigrateResult | null {
  if (countSessions(db) > 0 || getMeta(db, MIGRATED_KEY) !== undefined) return null;

  const mark = (): void => setMeta(db, MIGRATED_KEY, new Date().toISOString());

  let legacy: DatabaseSync;
  try {
    legacy = new DatabaseSync(legacyPath, { readOnly: true });
  } catch (err) {
    // 旧库不存在/打不开：打标记避免每次启动重试，不阻断启动。
    console.error(
      '旧库迁移跳过（无法打开旧库）:',
      err instanceof Error ? err.message : String(err)
    );
    mark();
    return null;
  }

  try {
    const result = migrateFrom(db, legacy);
    mark();
    return result;
  } catch (err) {
    console.error('旧库迁移失败:', err instanceof Error ? err.message : String(err));
    mark();
    return null;
  } finally {
    legacy.close();
  }
}
