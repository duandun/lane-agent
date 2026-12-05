import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type {
  LanePlugin,
  SessionStore,
  StorageOpenOptions,
  StorageProvider,
} from '@lane/lane-plugin';
import { createLaneServer, issueToken } from '../src/server';
import { createMemoryStorageProvider } from './support/memoryStorage';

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

function storagePlugin(provider: StorageProvider): LanePlugin {
  return {
    manifest: {
      id: `test.storage.${provider.id}`,
      version: '0.1.0',
      apiVersion: '1',
      kinds: ['storage'],
      permissions: [],
    },
    setup(ctx) {
      ctx.storage.register(provider);
    },
  };
}

async function start(plugins: LanePlugin[], configStorage?: string) {
  const root = await mkdtemp(join(tmpdir(), 'lane-storage-'));
  const configPath = join(root, 'lane.json');
  await writeFile(configPath, JSON.stringify(configStorage ? { storage: configStorage } : {}));
  const { token } = issueToken(60_000);
  const { app } = await createLaneServer({
    token,
    dataDir: root,
    configPath,
    defaultLocation: root,
    plugins,
  });
  const server = app.listen(0);
  servers.push(server);
  await new Promise((resolve) => server.once('listening', resolve));
  return {
    baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    token,
  };
}

const auth = (token: string) => ({
  Authorization: `Bearer ${token}`,
  'content-type': 'application/json',
});

describe('storage provider 选择', () => {
  it('按 lane.json 选择插件提供的 provider 并用于会话', async () => {
    const { baseUrl, token } = await start(
      [storagePlugin(createMemoryStorageProvider())],
      'memory'
    );
    const headers = auth(token);

    const created = await fetch(`${baseUrl}/v1/sessions`, { method: 'POST', headers, body: '{}' });
    expect(created.status).toBe(201);

    const plugins = await (await fetch(`${baseUrl}/v1/plugins`, { headers })).json();
    expect(plugins.storage).toBe('memory');

    const sessions = await (await fetch(`${baseUrl}/v1/sessions`, { headers })).json();
    expect(sessions.data).toHaveLength(1);
  });

  it('未知 provider id 在启动时报错', async () => {
    await expect(start([], 'missing')).rejects.toThrow('未知存储提供者：missing');
  });

  it('provider 初始化失败会中止启动并带出 id 和原因', async () => {
    const failing: StorageProvider = {
      id: 'failing',
      async open() {
        throw new Error('boom');
      },
    };

    await expect(start([storagePlugin(failing)], 'failing')).rejects.toThrow(
      '存储提供者 failing 初始化失败：boom'
    );
  });

  it('没有 storageConfig 时只把 dataDir 交给 provider', async () => {
    const { close, seen, root } = await probeStorage();
    expect(seen).toEqual({ dataDir: root });
    await close();
  });

  it('storageConfig 原样交给 provider，close 会关闭 store', async () => {
    const storeClose = vi.fn();
    const { close, seen, root } = await probeStorage({
      storageConfig: { path: 'custom.db' },
      storeClose,
    });

    expect(seen).toEqual({ dataDir: root, config: { path: 'custom.db' } });
    await close();
    expect(storeClose).toHaveBeenCalledOnce();
  });
});

async function probeStorage(
  options: { storageConfig?: unknown; storeClose?: () => void } = {}
): Promise<{ close: () => Promise<void>; seen: StorageOpenOptions | undefined; root: string }> {
  const root = await mkdtemp(join(tmpdir(), 'lane-storage-close-'));
  const configPath = join(root, 'lane.json');
  await writeFile(configPath, '{}');
  const base = await createMemoryStorageProvider().open({ dataDir: root });
  let seen: StorageOpenOptions | undefined;
  const provider: StorageProvider = {
    id: 'spy',
    async open(openOptions) {
      seen = openOptions;
      return { ...base, close: options.storeClose ?? base.close } as SessionStore;
    },
  };
  const { token } = issueToken(60_000);
  const { close } = await createLaneServer({
    token,
    dataDir: root,
    configPath,
    defaultLocation: root,
    storage: 'spy',
    ...(options.storageConfig !== undefined ? { storageConfig: options.storageConfig } : {}),
    plugins: [storagePlugin(provider)],
  });
  return { close, seen, root };
}
