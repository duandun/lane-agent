import { afterEach, describe, expect, it } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createLaneServer, issueToken } from '../src/server';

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

async function start() {
  const root = await mkdtemp(join(tmpdir(), 'lane-plugin-assets-'));
  await writeFile(
    join(root, 'kernel-plugin.mjs'),
    `export default {
  manifest: { id: 'test.asset', version: '0.1.0', apiVersion: '1', kinds: ['tool'], permissions: [] },
  setup() {},
};`
  );
  const renderer = `export default { manifest: { id: 'test.asset', version: '0.1.0', apiVersion: '1' }, setup() {} };`;
  await writeFile(join(root, 'renderer.mjs'), renderer);
  await writeFile(
    join(root, 'lane.json'),
    JSON.stringify({
      plugins: {
        entries: [{ module: './kernel-plugin.mjs', renderer: './renderer.mjs' }],
      },
    })
  );

  const { token } = issueToken(60_000);
  const app = await createLaneServer({
    token,
    databasePath: join(root, 'lane.db'),
    configPath: join(root, 'lane.json'),
    defaultLocation: root,
  });
  const server = app.listen(0);
  servers.push(server);
  await new Promise((resolve) => server.once('listening', resolve));
  return {
    baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    token,
    renderer,
  };
}

const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

describe('插件 renderer 资源', () => {
  it('诊断给出 renderer URL，带鉴权取回单文件 ESM', async () => {
    const { baseUrl, token, renderer } = await start();
    const headers = auth(token);

    const diagnostics = await (await fetch(`${baseUrl}/v1/plugins`, { headers })).json();
    const source = diagnostics.sources.find((item: any) => item.id === 'test.asset');
    expect(source.status).toBe('loaded');
    expect(source.rendererUrl).toBe('/v1/plugins/test.asset/renderer');

    const res = await fetch(`${baseUrl}${source.rendererUrl}`, { headers });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/javascript');
    expect(await res.text()).toBe(renderer);

    expect((await fetch(`${baseUrl}${source.rendererUrl}`)).status).toBe(401);
    expect((await fetch(`${baseUrl}/v1/plugins/missing/renderer`, { headers })).status).toBe(404);
  });
});
