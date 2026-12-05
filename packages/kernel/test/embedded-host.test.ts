import { describe, expect, it } from 'vitest';
import { access, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startLaneHost } from '../src/host/embedded-host';

describe('startLaneHost', () => {
  it('用 lane.db / lane.json 启动 server，关闭后端口释放', async () => {
    const base = await mkdtemp(join(tmpdir(), 'lane-host-'));
    const dataDir = join(base, 'data');
    const work = await mkdtemp(join(tmpdir(), 'lane-work-'));
    const host = await startLaneHost({
      dataDir,
      cors: ['http://localhost:5173'],
      defaultLocation: work,
    });
    try {
      const res = await fetch(`${host.url}/v1/health`, {
        headers: { Authorization: `Bearer ${host.token}` },
      });
      expect(res.status).toBe(200);
      // 桌面/CLI 入口默认加载与现有行为等价的 desktop-local profile。
      const plugins = await fetch(`${host.url}/v1/plugins`, {
        headers: { Authorization: `Bearer ${host.token}` },
      });
      expect((await plugins.json()).profile).toBe('desktop-local');
      await expect(access(join(dataDir, 'lane.db'))).resolves.toBeUndefined();
      await expect(access(join(dataDir, 'lane.json'))).resolves.toBeUndefined();
      expect(JSON.parse(await readFile(join(dataDir, 'lane.json'), 'utf8'))).toEqual({});
    } finally {
      await host.close();
    }
    await expect(fetch(`${host.url}/v1/health`)).rejects.toThrow();
    await rm(base, { recursive: true, force: true });
    await rm(work, { recursive: true, force: true });
  });
});
