import { describe, expect, it } from 'vitest';
import type { UIMessage } from 'ai';
import {
  appendMessage,
  countSessions,
  createSession,
  deleteSession,
  getMeta,
  getSession,
  listMessages,
  listSessions,
  openDatabase,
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

  it('非法 cursor 抛错', () => {
    const db = openDatabase(':memory:');
    expect(() => listSessions(db, { limit: 2, cursor: 'not-base64!!' })).toThrow(/游标/);
    // 合法 base64 但不是游标 JSON
    expect(() =>
      listSessions(db, { limit: 2, cursor: Buffer.from('{}').toString('base64') })
    ).toThrow(/游标/);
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
    expect(updated.updatedAt).toBeGreaterThanOrEqual(before.updatedAt);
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
  it('seq 从 1 单调递增，消息 JSON 往返一致', () => {
    const db = openDatabase(':memory:');
    const s = createSession(db, { location: '/w', title: 'x' });
    const m1 = msg('m1', '一');
    const m2 = msg('m2', '二');
    expect(appendMessage(db, s.id, m1).seq).toBe(1);
    expect(appendMessage(db, s.id, m2).seq).toBe(2);

    const all = listMessages(db, s.id, { limit: 10 });
    expect(all.next).toBeNull();
    expect(all.data).toEqual([m2, m1]); // seq 倒序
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

  it('非法 cursor 抛错', () => {
    const db = openDatabase(':memory:');
    const s = createSession(db, { location: '/w', title: 'x' });
    expect(() => listMessages(db, s.id, { limit: 2, cursor: 'xxx!!' })).toThrow(/游标/);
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
