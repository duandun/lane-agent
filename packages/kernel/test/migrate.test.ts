import { describe, expect, it } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { mkdtemp, rm } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  countSessions,
  createSession,
  getMeta,
  getSession,
  listMessages,
  openDatabase,
} from '../src/db';
import { migrateLegacyDatabase } from '../src/migrate';
import { createLaneServer, issueToken } from '../src/server';

/** 建一个最小旧 opencode.db：1 个会话 + user/assistant（text/reasoning/tool）+ 控制行 + 第二条 user。 */
function buildLegacyDb(path: string): void {
  const db = new DatabaseSync(path);
  db.exec(`
    CREATE TABLE session_v2 (
      id TEXT PRIMARY KEY,
      project_id TEXT,
      directory TEXT,
      title TEXT,
      time_created INTEGER,
      time_updated INTEGER,
      time_archived INTEGER
    );
    CREATE TABLE session_message (
      id TEXT PRIMARY KEY,
      session_id TEXT,
      type TEXT,
      seq INTEGER,
      time_created INTEGER,
      time_updated INTEGER,
      data TEXT
    );
  `);
  db.prepare(
    'INSERT INTO session_v2 (id, project_id, directory, title, time_created, time_updated, time_archived) VALUES (?, ?, ?, ?, ?, ?, ?)'
  ).run('sess-1', 'proj-1', '/legacy/project', '旧会话标题', 1000, 2000, null);

  const ins = db.prepare(
    'INSERT INTO session_message (id, session_id, type, seq, time_created, time_updated, data) VALUES (?, ?, ?, ?, ?, ?, ?)'
  );
  ins.run(
    'm-user',
    'sess-1',
    'user',
    1,
    1001,
    1001,
    JSON.stringify({ text: '你好', time: { created: 1001 } })
  );
  ins.run(
    'm-assistant',
    'sess-1',
    'assistant',
    2,
    1002,
    1002,
    JSON.stringify({
      time: { created: 1002 },
      agent: 'build',
      model: { providerID: 'openai', modelID: 'gpt' },
      content: [
        { type: 'text', text: '我来帮你' },
        { type: 'reasoning', text: '先想想' },
        {
          type: 'tool',
          id: 'tool-read',
          name: 'read',
          time: { created: 1003, completed: 1004 },
          state: { status: 'completed', input: { filePath: '/a' }, content: 'file contents' },
        },
        {
          type: 'tool',
          id: 'tool-bash',
          name: 'bash',
          time: { created: 1005 },
          state: { status: 'running', input: { command: 'ls' } },
        },
        {
          type: 'tool',
          id: 'tool-write',
          name: 'write',
          time: { created: 1006, completed: 1007 },
          state: { status: 'error', input: { path: '/b' }, content: 'permission denied' },
        },
      ],
      finish: 'end',
      tokens: { input: 10, output: 20 },
    })
  );
  ins.run('m-system', 'sess-1', 'system', 3, 1003, 1003, JSON.stringify({ text: 'system row' }));
  ins.run(
    'm-user-2',
    'sess-1',
    'user',
    4,
    1004,
    1004,
    JSON.stringify({ text: '第二条', time: { created: 1004 } })
  );
  db.close();
}

describe('migrateLegacyDatabase', () => {
  it('迁移会话与消息：parts 映射、seq 顺序、legacy: 前缀、时间戳保留', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'lane-migrate-'));
    const legacyPath = join(dir, 'legacy.db');
    buildLegacyDb(legacyPath);
    const db = openDatabase(join(dir, 'kernel.db'));

    expect(migrateLegacyDatabase(db, legacyPath)).toEqual({ sessions: 1, messages: 3 });

    // 会话：id/时间戳/目录/标题保留，archived 为 null 时不带。
    const s = getSession(db, 'sess-1')!;
    expect(s).toMatchObject({
      id: 'sess-1',
      location: '/legacy/project',
      title: '旧会话标题',
      createdAt: 1000,
      updatedAt: 2000,
    });
    expect(s.archived).toBeUndefined();

    // 消息按旧 seq 顺序（1,2,4），控制行（system）被跳过；listMessages 返回倒序。
    const msgs = listMessages(db, 'sess-1', { limit: 10 }).data;
    expect(msgs.map((m) => m.id)).toEqual([
      'legacy:m-user-2',
      'legacy:m-assistant',
      'legacy:m-user',
    ]);

    const assistant = msgs[1];
    expect(assistant.role).toBe('assistant');
    const [text, reasoning, read, bash, write] = assistant.parts as any[];
    expect([text, reasoning, read, bash, write].map((p: any) => p.type)).toEqual([
      'text',
      'reasoning',
      'tool-read',
      'tool-bash',
      'tool-write',
    ]);
    expect(read).toMatchObject({
      toolCallId: 'tool-read',
      state: 'output-available',
      input: { filePath: '/a' },
      output: 'file contents',
    });
    expect(bash).toMatchObject({ toolCallId: 'tool-bash', state: 'input-available' });
    expect(write).toMatchObject({
      toolCallId: 'tool-write',
      state: 'output-error',
      errorText: 'permission denied',
    });

    expect(getMeta(db, 'legacy_migrated_at')).toBeTypeOf('string');

    // 再次调用：目标库已有数据/已标记，返回 null 且不重复导入。
    expect(migrateLegacyDatabase(db, legacyPath)).toBeNull();
    expect(countSessions(db)).toBe(1);
    expect(listMessages(db, 'sess-1', { limit: 10 }).data).toHaveLength(3);

    db.close();
    await rm(dir, { recursive: true, force: true });
  });

  it('旧库不存在返回 null 并打标记，避免每次启动重试', () => {
    const db = openDatabase(':memory:');
    expect(migrateLegacyDatabase(db, join(tmpdir(), 'no-such-legacy.db'))).toBeNull();
    expect(countSessions(db)).toBe(0);
    expect(getMeta(db, 'legacy_migrated_at')).toBeTypeOf('string');
    db.close();
  });

  it('坏 JSON 行跳过，其余继续', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'lane-migrate-'));
    const legacyPath = join(dir, 'legacy.db');
    const legacy = new DatabaseSync(legacyPath);
    legacy.exec(`
      CREATE TABLE session_v2 (id TEXT PRIMARY KEY, directory TEXT, title TEXT, time_created INTEGER, time_updated INTEGER, time_archived INTEGER);
      CREATE TABLE session_message (id TEXT PRIMARY KEY, session_id TEXT, type TEXT, seq INTEGER, time_created INTEGER, time_updated INTEGER, data TEXT);
    `);
    legacy
      .prepare('INSERT INTO session_v2 VALUES (?, ?, ?, ?, ?, ?)')
      .run('s1', '/d', 't', 1, 2, null);
    const ins = legacy.prepare(
      'INSERT INTO session_message (id, session_id, type, seq, time_created, time_updated, data) VALUES (?, ?, ?, ?, ?, ?, ?)'
    );
    ins.run('good', 's1', 'user', 1, 1, 1, JSON.stringify({ text: 'ok' }));
    ins.run('bad', 's1', 'user', 2, 2, 2, '{not-json');
    legacy.close();

    const db = openDatabase(join(dir, 'kernel.db'));
    expect(migrateLegacyDatabase(db, legacyPath)).toEqual({ sessions: 1, messages: 1 });
    expect(listMessages(db, 's1', { limit: 10 }).data.map((m) => m.id)).toEqual(['legacy:good']);
    db.close();
    await rm(dir, { recursive: true, force: true });
  });

  it('目标库已有会话时不迁移、不打标记', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'lane-migrate-'));
    const legacyPath = join(dir, 'legacy.db');
    buildLegacyDb(legacyPath);
    const db = openDatabase(join(dir, 'kernel.db'));
    createSession(db, { location: '/w', title: 'existing' });

    expect(migrateLegacyDatabase(db, legacyPath)).toBeNull();
    expect(countSessions(db)).toBe(1);
    expect(getMeta(db, 'legacy_migrated_at')).toBeUndefined();
    db.close();
    await rm(dir, { recursive: true, force: true });
  });
});

describe('createLaneServer 启动迁移', () => {
  it('传 legacyDatabasePath 后旧会话经 /v1/sessions 与 /messages 可读', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'lane-migrate-srv-'));
    const legacyPath = join(dir, 'legacy.db');
    buildLegacyDb(legacyPath);
    const { token } = issueToken(60_000);
    const app = createLaneServer({
      root: dir,
      token,
      model: {} as any,
      databasePath: join(dir, 'kernel.db'),
      legacyDatabasePath: legacyPath,
    });
    const server = app.listen(0);
    await new Promise((r) => server.once('listening', r));
    const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const headers = { Authorization: `Bearer ${token}` };
    try {
      const sessions = await (await fetch(`${baseUrl}/v1/sessions`, { headers })).json();
      expect(sessions.data.map((s: any) => s.id)).toContain('sess-1');
      expect(sessions.data.find((s: any) => s.id === 'sess-1').title).toBe('旧会话标题');

      const msgs = await (
        await fetch(`${baseUrl}/v1/sessions/sess-1/messages`, { headers })
      ).json();
      expect(msgs.data.map((m: any) => m.id)).toEqual([
        'legacy:m-user',
        'legacy:m-assistant',
        'legacy:m-user-2',
      ]);
      const assistant = msgs.data[1];
      expect(assistant.parts.some((p: any) => p.type === 'tool-read')).toBe(true);
    } finally {
      server.closeAllConnections();
      await new Promise<void>((r) => server.close(() => r()));
      await rm(dir, { recursive: true, force: true });
    }
  });
});
