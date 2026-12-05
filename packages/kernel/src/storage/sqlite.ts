import { join } from 'node:path';
import type { UIMessage } from 'ai';
import type { SessionStore, StorageOpenOptions, StorageProvider } from '@lane/lane-plugin';
import type { LaneMessage } from '@lane/lane-protocol';
import {
  appendMessage,
  countSessions,
  createSession,
  deleteSession,
  getMeta,
  getSession,
  listAllMessages,
  listMessages,
  listSessions,
  mergeMessages,
  openDatabase,
  replaceMessages,
  setMeta,
  updateSessionTitle,
} from './sqliteDb';

/** SQLite 存储提供者 id；profile/config 用它选择实现。 */
export const SQLITE_STORAGE_ID = 'sqlite';

/**
 * 打开 `dataDir/lane.db` 并返回异步 SessionStore。
 * 内部复用现有同步 SQLite 函数；schema、游标和排序行为保持不变。
 */
export async function openSqliteStorage(options: StorageOpenOptions): Promise<SessionStore> {
  // config.path 覆盖默认的 dataDir/lane.db；provider 自己决定数据库位置。
  const config = options.config as { path?: unknown } | undefined;
  const path =
    typeof config?.path === 'string' && config.path
      ? config.path
      : join(options.dataDir, 'lane.db');
  const db = openDatabase(path);
  let closed = false;

  return {
    async close() {
      if (closed) return;
      closed = true;
      db.close();
    },
    async createSession(input) {
      return createSession(db, input);
    },
    async getSession(id) {
      return getSession(db, id);
    },
    async listSessions(input) {
      return listSessions(db, input);
    },
    async updateSessionTitle(id, title) {
      return updateSessionTitle(db, id, title);
    },
    async deleteSession(id) {
      return deleteSession(db, id);
    },
    async appendMessage(sessionID, message) {
      return appendMessage(db, sessionID, message as UIMessage);
    },
    async mergeMessages(sessionID, messages, options) {
      mergeMessages(db, sessionID, messages as UIMessage[], options);
    },
    async replaceMessages(sessionID, messages) {
      replaceMessages(db, sessionID, messages as UIMessage[]);
    },
    async listMessages(sessionID, input) {
      const page = listMessages(db, sessionID, input);
      return { data: page.data as LaneMessage[], next: page.next };
    },
    async listAllMessages(sessionID) {
      return listAllMessages(db, sessionID) as LaneMessage[];
    },
    async countSessions() {
      return countSessions(db);
    },
    async getMeta(key) {
      return getMeta(db, key);
    },
    async setMeta(key, value) {
      setMeta(db, key, value);
    },
  };
}

/** 内置 SQLite provider；可由 profile/config 按 id 选择。 */
export const sqliteStorageProvider: StorageProvider = {
  id: SQLITE_STORAGE_ID,
  open: openSqliteStorage,
};
