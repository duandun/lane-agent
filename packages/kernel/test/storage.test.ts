import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { LaneMessage } from '@lane/lane-protocol';
import {
  InvalidCursorError,
  MessageNotFoundError,
  type SessionStore,
  type StorageProvider,
} from '@lane/lane-plugin';
import { sqliteStorageProvider } from '../src/storage/sqlite';
import { memoryStorageProvider } from './support/memoryStorage';

const providers: StorageProvider[] = [sqliteStorageProvider, memoryStorageProvider];
const dirs: string[] = [];

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function openProvider(provider: StorageProvider) {
  const dir = await mkdtemp(join(tmpdir(), `lane-${provider.id}-`));
  dirs.push(dir);
  return { dir, store: await provider.open({ dataDir: dir }) };
}

function msg(id: string, text: string): LaneMessage {
  return { id, role: 'user', parts: [{ type: 'text', text }] };
}

function textOf(message: LaneMessage): string {
  const part = message.parts[0];
  return part && part.type === 'text' ? part.text : '';
}

for (const provider of providers) {
  describe(`${provider.id} SessionStore`, () => {
    let store: SessionStore;

    beforeEach(async () => {
      ({ store } = await openProvider(provider));
    });

    afterEach(async () => {
      await store.close();
    });

    it('会话创建、读取、改标题、删除', async () => {
      const created = await store.createSession({ location: '/w', title: 'A' });
      expect(await store.getSession(created.id)).toEqual(created);
      expect(await store.getSession('missing')).toBeUndefined();

      const updated = await store.updateSessionTitle(created.id, 'B');
      expect(updated?.title).toBe('B');
      expect(updated!.updatedAt).toBeGreaterThanOrEqual(created.updatedAt);
      expect((await store.getSession(created.id))?.title).toBe('B');

      expect(await store.deleteSession(created.id)).toBe(true);
      expect(await store.getSession(created.id)).toBeUndefined();
      expect(await store.deleteSession(created.id)).toBe(false);
    });

    it('会话列表按 updated 倒序分页，不重复不遗漏', async () => {
      const pause = () => new Promise((resolve) => setTimeout(resolve, 2));
      const a = await store.createSession({ location: '/w', title: 'a' });
      await pause();
      const b = await store.createSession({ location: '/w', title: 'b' });
      await pause();
      const d = await store.createSession({ location: '/w', title: 'd' });
      await pause();
      const c = await store.createSession({ location: '/other', title: 'c' });

      const page1 = await store.listSessions({ limit: 2, location: '/w' });
      expect(page1.data.map((item) => item.id)).toEqual([d.id, b.id]);
      expect(page1.next).toBeTypeOf('string');

      const page2 = await store.listSessions({
        limit: 2,
        location: '/w',
        cursor: page1.next!,
      });
      expect(page2.data.map((item) => item.id)).toEqual([a.id]);
      expect(page2.next).toBeNull();

      const all = await store.listSessions({ limit: 10 });
      expect(all.data.map((item) => item.id)).toEqual([c.id, d.id, b.id, a.id]);
    });

    it('消息追加分配递增 seq，列表从新到旧', async () => {
      const session = await store.createSession({ location: '/w', title: 'm' });
      await store.appendMessage(session.id, msg('m1', 'one'));
      await store.appendMessage(session.id, msg('m2', 'two'));
      await store.appendMessage(session.id, msg('m3', 'three'));

      const page1 = await store.listMessages(session.id, { limit: 2 });
      expect(page1.data.map((item) => item.id)).toEqual(['m3', 'm2']);
      expect(page1.data[0].metadata?.created).toBeTypeOf('number');
      expect(page1.next).toBeTypeOf('string');

      const page2 = await store.listMessages(session.id, {
        limit: 2,
        cursor: page1.next!,
      });
      expect(page2.data.map((item) => item.id)).toEqual(['m1']);

      const all = await store.listAllMessages(session.id);
      expect(all.map((item) => item.id)).toEqual(['m1', 'm2', 'm3']);
    });

    it('mergeMessages 按 id 合并、保留已有 metadata、追加新消息', async () => {
      const session = await store.createSession({ location: '/w', title: 'merge' });
      await store.appendMessage(session.id, {
        ...msg('m1', 'old'),
        metadata: { created: 111, steps: [{ index: 0 }] } as any,
      });
      await store.appendMessage(session.id, msg('m2', 'two'));

      await store.mergeMessages(session.id, [
        { ...msg('m1', 'new'), metadata: { created: 999 } },
        msg('m3', 'three'),
      ]);

      const all = await store.listAllMessages(session.id);
      expect(all.map((item) => item.id)).toEqual(['m1', 'm2', 'm3']);
      expect(textOf(all[0])).toBe('new');
      expect(all[0].metadata?.created).toBe(111);
      expect(all[0].metadata?.steps).toEqual([{ index: 0 }]);
    });

    it('mergeMessages 支持 truncateAfter，目标不存在抛错', async () => {
      const session = await store.createSession({ location: '/w', title: 'cut' });
      await store.appendMessage(session.id, msg('m1', 'one'));
      await store.appendMessage(session.id, msg('m2', 'two'));
      await store.appendMessage(session.id, msg('m3', 'three'));

      await store.mergeMessages(session.id, [msg('m4', 'four')], {
        truncateAfter: 'm2',
      });
      expect((await store.listAllMessages(session.id)).map((item) => item.id)).toEqual([
        'm1',
        'm2',
        'm4',
      ]);

      await expect(
        store.mergeMessages(session.id, [], { truncateAfter: 'missing' })
      ).rejects.toThrow(MessageNotFoundError);
    });

    it('replaceMessages 按数组顺序重写 seq', async () => {
      const session = await store.createSession({ location: '/w', title: 'replace' });
      await store.appendMessage(session.id, msg('old', 'old'));

      await store.replaceMessages(session.id, [msg('a', 'A'), msg('b', 'B')]);
      const all = await store.listAllMessages(session.id);
      expect(all.map((item) => item.id)).toEqual(['a', 'b']);
      expect(textOf(all[0])).toBe('A');
    });

    it('非法游标抛 InvalidCursorError', async () => {
      await expect(store.listSessions({ limit: 2, cursor: 'bad!!' })).rejects.toThrow(
        InvalidCursorError
      );
      const session = await store.createSession({ location: '/w', title: 'c' });
      await expect(store.listMessages(session.id, { limit: 2, cursor: 'bad!!' })).rejects.toThrow(
        InvalidCursorError
      );
    });

    it('meta 与 countSessions', async () => {
      expect(await store.countSessions()).toBe(0);
      await store.setMeta('k', 'v');
      expect(await store.getMeta('k')).toBe('v');
      expect(await store.getMeta('missing')).toBeUndefined();
      await store.createSession({ location: '/w', title: 'x' });
      expect(await store.countSessions()).toBe(1);
    });
  });
}

describe('SQLite storage provider', () => {
  it('重开后保留会话和消息', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'lane-sqlite-reopen-'));
    dirs.push(dir);
    let store = await sqliteStorageProvider.open({ dataDir: dir });
    const session = await store.createSession({ location: '/w', title: 'persist' });
    await store.appendMessage(session.id, msg('m1', 'hello'));
    await store.close();

    store = await sqliteStorageProvider.open({ dataDir: dir });
    expect((await store.getSession(session.id))?.title).toBe('persist');
    expect((await store.listAllMessages(session.id)).map((item) => item.id)).toEqual(['m1']);
    await store.close();
  });

  it('数据目录不可用时 open 抛错', async () => {
    const file = join(tmpdir(), `lane-not-a-dir-${Date.now()}`);
    await writeFile(file, 'x');
    await expect(sqliteStorageProvider.open({ dataDir: file })).rejects.toBeTruthy();
    await rm(file, { force: true });
  });
});
