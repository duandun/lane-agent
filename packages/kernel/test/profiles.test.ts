import { afterEach, describe, expect, it } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createLaneServer, issueToken } from '../src/server';
import { builtinProfile, type BuiltinProfileID } from '../src/plugins/profiles';

const servers: Server[] = [];

afterEach(async () => {
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise<void>((resolve) => {
          server.closeAllConnections();
          server.close(() => resolve());
        })
    )
  );
});

async function start(profile: BuiltinProfileID) {
  const root = await mkdtemp(join(tmpdir(), 'lane-profile-'));
  const configPath = join(root, 'lane.json');
  await writeFile(configPath, '{}\n');
  const { token } = issueToken(60_000);
  const app = await createLaneServer({
    token,
    databasePath: join(root, 'lane.db'),
    configPath,
    defaultLocation: root,
    profile,
  });
  const server = app.listen(0);
  servers.push(server);
  await new Promise((resolve) => server.once('listening', resolve));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const res = await fetch(`${baseUrl}/v1/plugins`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  return {
    baseUrl,
    token,
    snapshot: (await res.json()) as {
      profile?: string;
      storage?: string;
      plugins: Array<{ id: string; kinds?: string[] }>;
    },
  };
}

const idsOf = (profile: BuiltinProfileID) =>
  builtinProfile(profile).plugins.map((p) => p.manifest.id);

describe('内置 profile', () => {
  it('desktop-local 与现有内置插件组合等价', async () => {
    const { snapshot } = await start('desktop-local');
    expect(snapshot.profile).toBe('desktop-local');
    expect(snapshot.storage).toBe('sqlite');
    expect(snapshot.plugins.map((plugin) => plugin.id).sort()).toEqual([
      'lane.model.openai-compatible',
      'lane.policy.permission-mode',
      'lane.skill.local',
      'lane.storage.sqlite',
      'lane.tool.fs',
      'lane.tool.question',
      'lane.tool.search',
      'lane.tool.shell',
      'lane.tool.web',
    ]);
    expect(snapshot.plugins.every((plugin) => (plugin.kinds?.length ?? 0) > 0)).toBe(true);
    expect(snapshot.plugins.find((plugin) => plugin.id === 'lane.tool.fs')?.kinds).toEqual([
      'tool',
      'view',
    ]);
  });

  it('headless 与 test 组合不同插件集合并能启动', async () => {
    const headless = await start('headless');
    const test = await start('test');
    expect(headless.snapshot.profile).toBe('headless');
    expect(test.snapshot.profile).toBe('test');
    expect(idsOf('headless')).not.toContain('lane.tool.question');
    expect(idsOf('headless')).toContain('lane.skill.local');
    expect(idsOf('test')).not.toContain('lane.tool.shell');
    expect(idsOf('test')).not.toContain('lane.tool.web');
    expect(idsOf('test')).not.toContain('lane.skill.local');
    expect(idsOf('test')).toContain('lane.storage.sqlite');

    const health = await fetch(`${headless.baseUrl}/v1/health`, {
      headers: { Authorization: `Bearer ${headless.token}` },
    });
    expect(health.status).toBe(200);
    expect((await health.json()).capabilities).toContain('plugins');
  });

  it('诊断可按 profile 查看插件、状态和注册项', async () => {
    const { baseUrl, token, snapshot } = await start('desktop-local');
    const headers = { Authorization: `Bearer ${token}` };
    const res = await fetch(`${baseUrl}/v1/plugins?profile=headless`, { headers });
    const headless = (await res.json()) as {
      profile?: string;
      plugins: Array<{ id: string; status: string; registrations: { tools: string[] } }>;
    };
    expect(headless.profile).toBe('headless');
    expect(headless.plugins.map((plugin) => plugin.id)).toContain('lane.skill.local');
    expect(headless.plugins.every((plugin) => plugin.status === 'loaded')).toBe(true);
    expect(
      headless.plugins.find((plugin) => plugin.id === 'lane.tool.fs')?.registrations.tools
    ).toEqual(['read', 'write', 'edit']);
    // 查询其他 profile 不改变当前宿主的加载状态。
    expect(snapshot.profile).toBe('desktop-local');

    const missing = await fetch(`${baseUrl}/v1/plugins?profile=nope`, { headers });
    expect(missing.status).toBe(404);
  });
});
