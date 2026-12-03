import { describe, expect, it, vi } from 'vitest';
import { saveAttachments, uniqueName } from '@core/lib/attachments';
import type { Client } from '@core/lib/client';

/** 只实现 file 命名空间的 Client，任何遗留的 appBridge.fs 调用都不会经过这里。 */
function fakeClient(entries: { name: string; path: string; dir: boolean }[] = []) {
  const file = {
    read: vi.fn(async () => ''),
    write: vi.fn(async () => undefined),
    list: vi.fn(async () => ({ entries })),
    writeBytes: vi.fn(async () => undefined),
  };
  return { client: { file } as unknown as Client, file };
}

describe('uniqueName', () => {
  it('没有同名文件时保持原名', () => {
    expect(uniqueName(new Set(['a.txt']), 'b.txt')).toBe('b.txt');
  });

  it('同名文件追加序号，并跳过已占用的序号', () => {
    expect(uniqueName(new Set(['a.txt']), 'a.txt')).toBe('a (1).txt');
    expect(uniqueName(new Set(['a.txt', 'a (1).txt']), 'a.txt')).toBe('a (2).txt');
  });
});

describe('saveAttachments', () => {
  it('列目录后通过 client.file.writeBytes 写入二进制', async () => {
    const { client, file } = fakeClient([{ name: 'a.txt', path: 'a.txt', dir: false }]);
    const saved = new Map<string, string>();
    const data = new Uint8Array([1, 2, 3]);

    await saveAttachments({
      client,
      location: '/work',
      files: [{ uid: 'u1', name: 'a.txt', data }],
      saved,
    });

    expect(file.list).toHaveBeenCalledWith({ location: '/work' });
    expect(file.writeBytes).toHaveBeenCalledWith({
      location: '/work',
      path: 'a (1).txt',
      data,
    });
    expect(saved.get('u1')).toBe('a (1).txt');
  });

  it('没有 location 时交给内核默认目录', async () => {
    const { client, file } = fakeClient();
    const data = new Uint8Array();

    await saveAttachments({
      client,
      files: [{ uid: 'u1', name: 'b.bin', data }],
      saved: new Map(),
    });

    expect(file.list).toHaveBeenCalledWith(undefined);
    expect(file.writeBytes).toHaveBeenCalledWith({ path: 'b.bin', data });
  });
});
