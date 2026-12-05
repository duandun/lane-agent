import { describe, expect, it } from 'vitest';
import { mkdtemp, realpath, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LocationError, resolveLocation } from '../src/workspace/locations';

describe('resolveLocation', () => {
  it('返回目录的 realpath', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'lane-loc-'));
    expect(await resolveLocation(dir)).toBe(await realpath(dir));
  });

  it('拒绝相对路径、文件和不存在的路径', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'lane-loc-'));
    const file = join(dir, 'a.txt');
    await writeFile(file, 'x');
    await expect(resolveLocation('relative/path')).rejects.toBeInstanceOf(LocationError);
    await expect(resolveLocation(file)).rejects.toBeInstanceOf(LocationError);
    await expect(resolveLocation(join(dir, 'missing'))).rejects.toBeInstanceOf(LocationError);
    await expect(resolveLocation(join(dir, '..', 'x'))).rejects.toBeInstanceOf(LocationError);
  });

  it('软链接目录解析成目标 realpath', async () => {
    const target = await mkdtemp(join(tmpdir(), 'lane-loc-target-'));
    const root = await mkdtemp(join(tmpdir(), 'lane-loc-'));
    const link = join(root, 'link');
    await symlink(target, link, 'dir');
    expect(await resolveLocation(link)).toBe(await realpath(target));
  });
});
