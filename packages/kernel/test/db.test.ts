import { describe, expect, it } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { UIMessage } from 'ai';
import {
  appendMessage,
  countSessions,
  createSession,
  deleteSession,
  getMeta,
  getSession,
  InvalidCursorError,
  listMessages,
  listSessions,
  openDatabase,
  replaceMessages,
  setMeta,
  updateSessionTitle,
} from '../src/db';

/** 造一条最小的 UIMessage，只为验证 JSON 存取的往返。 */
function msg(id: string, text: string): UIMessage {
  return { id, role: 'user', parts: [{ type: 'text', text }] };
}

describe('openDatabase', () => {
  it('内存库可建表并读写会话，user_version 已设置', () => {
    const db = openDatabase(':memory:');
    expect(db.prepare('PRAGMA user_version').get()).toEqual({ user_version: 1 });
    const s = createSession(db, { location: '/w', title: '会话' });
    expect(s.id).toBeTruthy();
    expect(s.location).toBe('/w');
    expect(s.title).toBe('会话');
    expect(s.createdAt).toBe(s.updatedAt);
    expect(getSession(db, s.id)).toEqual(s);
    expect(getSession(db, 'missing')).toBeUndefined();
    db.close();
  });

  it('文件路径可打开重读，且更高版本的库不会被降级', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'lane-db-'));
    const path = join(dir, 'kernel.db');
    const db = openDatabase(path);
    const s = createSession(db, { location: '/w', title: 'file' });
    db.close();

    const reopened = openDatabase(path);
    expect(getSession(reopened, s.id)).toEqual(s);
    expect(reopened.prepare('PRAGMA user_version').get()).toEqual({ user_version: 1 });
    // 模拟未来 v2 库：再次打开不应被重置回 1。
    reopened.exec('PRAGMA user_version = 2');
    reopened.close();

    const future = openDatabase(path);
    expect(future.prepare('PRAGMA user_version').get()).toEqual({ user_version: 2 });
    future.close();
    await rm(dir, { recursive: true, force: true });
  });
});

describe('listSessions', () => {
  it('limit + cursor 翻页不重复、不遗漏', () => {
    const db = openDatabase(':memory:');
    const ids = ['a', 'b', 'c'].map((t) => createSession(db, { location: '/w', title: t }).id);

    const page1 = listSessions(db, { limit: 2 });
    expect(page1.data).toHaveLength(2);
    expect(page1.next).toBeTypeOf('string');

    const page2 = listSessions(db, { limit: 2, cursor: page1.next! });
    expect(page2.data).toHaveLength(1);
    expect(page2.next).toBeNull();

    const seen = [...page1.data, ...page2.data].map((s) => s.id);
    expect(new Set(seen).size).toBe(3);
    expect(seen.sort()).toEqual(ids.sort());
    db.close();
  });

  it('刚好一页时 next 为 null', () => {
    const db = openDatabase(':memory:');
    createSession(db, { location: '/w', title: 'a' });
    createSession(db, { location: '/w', title: 'b' });
    const page = listSessions(db, { limit: 2 });
    expect(page.data).toHaveLength(2);
    expect(page.next).toBeNull();
    db.close();
  });

  it('limit 超过 200 时按上限截断', () => {
    const db = openDatabase(':memory:');
    for (let i = 0; i < 201; i += 1) createSession(db, { location: '/w', title: `s${i}` });
    const page = listSessions(db, { limit: 500 });
    expect(page.data).toHaveLength(200);
    expect(page.next).toBeTypeOf('string');
    db.close();
  });

  it('游标指向已删除行时不崩溃，返回剩余页', () => {
    const db = openDatabase(':memory:');
    ['a', 'b', 'c'].forEach((t) => createSession(db, { location: '/w', title: t }));
    const page1 = listSessions(db, { limit: 2 });
    const deleted = page1.data[1];
    deleteSession(db, deleted.id);

    // 游标是值边界而非行引用，源行被删仍能继续翻页。
    const page2 = listSessions(db, { limit: 2, cursor: page1.next! });
    expect(page2.data).toHaveLength(1);
    expect(page2.data[0].id).not.toBe(deleted.id);
    db.close();
  });

  it('非法 cursor 抛 InvalidCursorError', () => {
    const db = openDatabase(':memory:');
    expect(() => listSessions(db, { limit: 2, cursor: 'not-base64!!' })).toThrow(
      InvalidCursorError
    );
    // 合法 base64 但不是游标 JSON
    expect(() =>
      listSessions(db, { limit: 2, cursor: Buffer.from('{}').toString('base64') })
    ).toThrow(InvalidCursorError);
    db.close();
  });

  it('默认排除归档，archived=true 只返回归档', () => {
    const db = openDatabase(':memory:');
    const active = createSession(db, { location: '/w', title: 'active' });
    const archived = createSession(db, { location: '/w', title: 'archived' });
    db.prepare('UPDATE session SET archived = ? WHERE id = ?').run(Date.now(), archived.id);

    expect(listSessions(db, { limit: 10 }).data.map((s) => s.id)).toEqual([active.id]);
    expect(listSessions(db, { limit: 10, archived: true }).data.map((s) => s.id)).toEqual([
      archived.id,
    ]);
    db.close();
  });
});

describe('updateSessionTitle', () => {
  it('只更新 title 与 updated，createdAt/location 不变', () => {
    const db = openDatabase(':memory:');
    const s = createSession(db, { location: '/w', title: '旧' });
    const before = getSession(db, s.id)!;
    const updated = updateSessionTitle(db, s.id, '新')!;

    expect(updated.title).toBe('新');
    expect(updated.createdAt).toBe(before.createdAt);
    expect(updated.location).toBe('/w');
    expect(updated.updatedAt).toBeGreaterThan(before.updatedAt);
    expect(getSession(db, s.id)!.title).toBe('新');
    expect(updateSessionTitle(db, 'missing', 'x')).toBeUndefined();
    db.close();
  });
});

describe('deleteSession', () => {
  it('删除会话并级联删除消息，重复删除返回 false', () => {
    const db = openDatabase(':memory:');
    const s = createSession(db, { location: '/w', title: 'x' });
    appendMessage(db, s.id, msg('m1', 'a'));
    appendMessage(db, s.id, msg('m2', 'b'));
    expect(listMessages(db, s.id, { limit: 10 }).data).toHaveLength(2);

    expect(deleteSession(db, s.id)).toBe(true);
    expect(getSession(db, s.id)).toBeUndefined();
    expect(listMessages(db, s.id, { limit: 10 }).data).toHaveLength(0);
    expect(deleteSession(db, s.id)).toBe(false);
    db.close();
  });
});

describe('appendMessage / listMessages', () => {
  it('seq 从 1 单调递增，消息 JSON 往返一致，updated 递增', () => {
    const db = openDatabase(':memory:');
    const s = createSession(db, { location: '/w', title: 'x' });
    const before = getSession(db, s.id)!.updatedAt;
    const m1 = msg('m1', '一');
    const m2 = msg('m2', '二');
    expect(appendMessage(db, s.id, m1).seq).toBe(1);
    expect(appendMessage(db, s.id, m2).seq).toBe(2);

    const all = listMessages(db, s.id, { limit: 10 });
    expect(all.next).toBeNull();
    expect(all.data).toEqual([m2, m1]); // seq 倒序
    expect(getSession(db, s.id)!.updatedAt).toBeGreaterThan(before);
    db.close();
  });

  it('按 seq 倒序分页，游标翻页不重复', () => {
    const db = openDatabase(':memory:');
    const s = createSession(db, { location: '/w', title: 'x' });
    ['a', 'b', 'c'].forEach((t, i) => appendMessage(db, s.id, msg(`m${i}`, t)));

    const page1 = listMessages(db, s.id, { limit: 2 });
    expect(page1.data.map((m) => m.id)).toEqual(['m2', 'm1']);
    expect(page1.next).toBeTypeOf('string');

    const page2 = listMessages(db, s.id, { limit: 2, cursor: page1.next! });
    expect(page2.data.map((m) => m.id)).toEqual(['m0']);
    expect(page2.next).toBeNull();
    db.close();
  });

  it('非法 cursor 抛 InvalidCursorError', () => {
    const db = openDatabase(':memory:');
    const s = createSession(db, { location: '/w', title: 'x' });
    expect(() => listMessages(db, s.id, { limit: 2, cursor: 'xxx!!' })).toThrow(InvalidCursorError);
    db.close();
  });
});

describe('replaceMessages', () => {
  it('整段替换按数组顺序写 seq 1..n，重复 id 可再次写入', () => {
    const db = openDatabase(':memory:');
    const s = createSession(db, { location: '/w', title: 'x' });
    const before = getSession(db, s.id)!.updatedAt;
    const history = [msg('m1', '一'), msg('m2', '二')];

    replaceMessages(db, s.id, history);
    expect(listMessages(db, s.id, { limit: 10 }).data).toEqual([history[1], history[0]]);

    // 同一批 id 再次替换不冲突：先删后插，符合每轮传完整历史的语义。
    replaceMessages(db, s.id, history);
    expect(listMessages(db, s.id, { limit: 10 }).data).toEqual([history[1], history[0]]);
    expect(getSession(db, s.id)!.updatedAt).toBeGreaterThan(before);
    db.close();
  });

  it('替换为更短的历史会清掉多余旧消息', () => {
    const db = openDatabase(':memory:');
    const s = createSession(db, { location: '/w', title: 'x' });
    appendMessage(db, s.id, msg('old1', 'a'));
    appendMessage(db, s.id, msg('old2', 'b'));

    const kept = msg('new1', 'c');
    replaceMessages(db, s.id, [kept]);
    expect(listMessages(db, s.id, { limit: 10 }).data).toEqual([kept]);
    db.close();
  });
});

describe('countSessions / meta', () => {
  it('countSessions 统计全部会话（含归档），meta 可读写覆盖', () => {
    const db = openDatabase(':memory:');
    expect(countSessions(db)).toBe(0);
    createSession(db, { location: '/w', title: 'a' });
    const b = createSession(db, { location: '/w', title: 'b' });
    db.prepare('UPDATE session SET archived = ? WHERE id = ?').run(Date.now(), b.id);
    expect(countSessions(db)).toBe(2);

    expect(getMeta(db, 'legacy_migrated_at')).toBeUndefined();
    setMeta(db, 'legacy_migrated_at', 'v1');
    expect(getMeta(db, 'legacy_migrated_at')).toBe('v1');
    setMeta(db, 'legacy_migrated_at', 'v2');
    expect(getMeta(db, 'legacy_migrated_at')).toBe('v2');
    db.close();
  });
});
