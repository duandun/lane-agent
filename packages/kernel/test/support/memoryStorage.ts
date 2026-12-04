import { randomUUID } from 'node:crypto';
import type { LaneMessage } from '@lane/lane-protocol';
import {
  InvalidCursorError,
  MessageNotFoundError,
  type MessageMergeOptions,
  type SessionListQuery,
  type SessionStore,
  type StorageProvider,
  type StoredSession,
} from '@lane/lane-plugin';

type Row = { seq: number; message: LaneMessage; created: number };
type State = {
  sessions: Map<string, StoredSession>;
  messages: Map<string, Row[]>;
  meta: Map<string, string>;
};

/** 同一 dataDir 重开时保留数据，模拟持久化 provider。 */
const states = new Map<string, State>();

const MAX_LIMIT = 200;

function limitOf(limit: number): number {
  if (!Number.isFinite(limit)) return MAX_LIMIT;
  return Math.min(Math.max(Math.floor(limit), 1), MAX_LIMIT);
}

function encodeCursor(
  value: { v: 1; updated: number; id: string } | { v: 1; seq: number }
): string {
  return Buffer.from(JSON.stringify(value), 'utf8').toString('base64');
}

function decodeSessionCursor(raw: string): { updated: number; id: string } {
  try {
    const parsed = JSON.parse(Buffer.from(raw, 'base64').toString('utf8')) as Record<
      string,
      unknown
    >;
    if (parsed.v === 1 && typeof parsed.updated === 'number' && typeof parsed.id === 'string') {
      return { updated: parsed.updated, id: parsed.id };
    }
  } catch {
    // 和格式错误一样统一按非法游标处理。
  }
  throw new InvalidCursorError();
}

function decodeMessageCursor(raw: string): number {
  try {
    const parsed = JSON.parse(Buffer.from(raw, 'base64').toString('utf8')) as Record<
      string,
      unknown
    >;
    if (parsed.v === 1 && typeof parsed.seq === 'number') return parsed.seq;
  } catch {
    // 同上。
  }
  throw new InvalidCursorError();
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function withCreated(message: LaneMessage, created: number, force = false): LaneMessage {
  const metadata = (isRecord(message.metadata) ? message.metadata : {}) as Record<string, unknown>;
  return {
    ...message,
    metadata: {
      ...metadata,
      created: force || typeof metadata.created !== 'number' ? created : metadata.created,
    } as LaneMessage['metadata'],
  };
}

function touch(session: StoredSession): void {
  session.updatedAt = Math.max(Date.now(), session.updatedAt + 1);
}

function storeOf(state: State): SessionStore {
  return {
    async close() {
      // 内存实现无需释放资源；同一 dataDir 重开仍能读到数据。
    },
    async createSession(input) {
      const now = Date.now();
      const session: StoredSession = {
        id: randomUUID(),
        location: input.location,
        title: input.title,
        createdAt: now,
        updatedAt: now,
      };
      state.sessions.set(session.id, session);
      return { ...session };
    },
    async getSession(id) {
      const session = state.sessions.get(id);
      return session ? { ...session } : undefined;
    },
    async listSessions(input: SessionListQuery) {
      const limit = limitOf(input.limit);
      const cursor = input.cursor ? decodeSessionCursor(input.cursor) : undefined;
      const list = [...state.sessions.values()]
        .filter((session) => (input.archived ? session.archived !== undefined : !session.archived))
        .filter((session) => !input.location || session.location === input.location)
        .sort((a, b) => b.updatedAt - a.updatedAt || b.id.localeCompare(a.id))
        .filter(
          (session) =>
            !cursor ||
            session.updatedAt < cursor.updated ||
            (session.updatedAt === cursor.updated && session.id < cursor.id)
        );
      const data = list.slice(0, limit).map((session) => ({ ...session }));
      const last = data[data.length - 1];
      return {
        data,
        next:
          list.length > limit && last
            ? encodeCursor({ v: 1, updated: last.updatedAt, id: last.id })
            : null,
      };
    },
    async updateSessionTitle(id, title) {
      const session = state.sessions.get(id);
      if (!session) return undefined;
      session.title = title;
      touch(session);
      return { ...session };
    },
    async deleteSession(id) {
      if (!state.sessions.delete(id)) return false;
      state.messages.delete(id);
      return true;
    },
    async appendMessage(sessionID, message) {
      const session = state.sessions.get(sessionID);
      if (!session) throw new Error(`会话不存在：${sessionID}`);
      const rows = state.messages.get(sessionID) ?? [];
      const seq = (rows[rows.length - 1]?.seq ?? 0) + 1;
      rows.push({ seq, message, created: Date.now() });
      state.messages.set(sessionID, rows);
      touch(session);
      return { seq };
    },
    async mergeMessages(sessionID, messages, options: MessageMergeOptions = {}) {
      const session = state.sessions.get(sessionID);
      if (!session) throw new Error(`会话不存在：${sessionID}`);
      let rows = state.messages.get(sessionID) ?? [];
      if (options.truncateAfter) {
        const target = rows.find((row) => row.message.id === options.truncateAfter);
        if (!target) throw new MessageNotFoundError(options.truncateAfter);
        rows = rows.filter((row) => row.seq <= target.seq);
      }
      for (const message of messages) {
        const index = rows.findIndex((row) => row.message.id === message.id);
        if (index >= 0) {
          const existing = rows[index];
          const merged = withCreated(message, existing.created, true);
          if (!options.authoritativeMetadata && isRecord(existing.message.metadata)) {
            const previous = existing.message.metadata as Record<string, unknown>;
            const metadata = { ...(merged.metadata as Record<string, unknown>) };
            for (const key of ['created', 'steps', 'context', 'compaction', 'output', 'error']) {
              if (previous[key] !== undefined) metadata[key] = previous[key];
            }
            merged.metadata = metadata as LaneMessage['metadata'];
          }
          rows[index] = { ...existing, message: merged };
        } else {
          rows.push({
            seq: (rows[rows.length - 1]?.seq ?? 0) + 1,
            message: withCreated(message, Date.now(), true),
            created: Date.now(),
          });
        }
      }
      state.messages.set(sessionID, rows);
      touch(session);
    },
    async replaceMessages(sessionID, messages) {
      const session = state.sessions.get(sessionID);
      if (!session) throw new Error(`会话不存在：${sessionID}`);
      const stamp = Date.now();
      state.messages.set(
        sessionID,
        messages.map((message, index) => ({
          seq: index + 1,
          message: withCreated(message, stamp, true),
          created: stamp,
        }))
      );
      touch(session);
    },
    async listMessages(sessionID, input) {
      const limit = limitOf(input.limit);
      const cursor = input.cursor ? decodeMessageCursor(input.cursor) : undefined;
      const rows = [...(state.messages.get(sessionID) ?? [])]
        .filter((row) => cursor === undefined || row.seq < cursor)
        .sort((a, b) => b.seq - a.seq);
      const page = rows.slice(0, limit);
      const last = page[page.length - 1];
      return {
        data: page.map((row) => withCreated(row.message, row.created)),
        next: rows.length > limit && last ? encodeCursor({ v: 1, seq: last.seq }) : null,
      };
    },
    async listAllMessages(sessionID) {
      return [...(state.messages.get(sessionID) ?? [])]
        .sort((a, b) => a.seq - b.seq)
        .map((row) => withCreated(row.message, row.created));
    },
    async countSessions() {
      return state.sessions.size;
    },
    async getMeta(key) {
      return state.meta.get(key);
    },
    async setMeta(key, value) {
      state.meta.set(key, value);
    },
  };
}

export function createMemoryStorageProvider(): StorageProvider {
  return {
    id: 'memory',
    async open({ dataDir }) {
      let state = states.get(dataDir);
      if (!state) {
        state = { sessions: new Map(), messages: new Map(), meta: new Map() };
        states.set(dataDir, state);
      }
      return storeOf(state);
    },
  };
}

export const memoryStorageProvider = createMemoryStorageProvider();
