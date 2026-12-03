import { describe, expect, it } from 'vitest';
import type { AddressInfo } from 'node:net';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createLaneServer, issueToken } from '../src/server';
import { deleteModel, patchModel, readConfigLayers, writeModel } from '../src/configApi';

async function setup() {
  const base = await mkdtemp(join(tmpdir(), 'lane-config-api-'));
  const configPath = join(base, 'global', 'lane.json');
  const location = join(base, 'project');
  await mkdir(dirname(configPath), { recursive: true });
  await mkdir(join(location, '.lane'), { recursive: true });
  return { base, configPath, location };
}

const readJson = async (path: string) => JSON.parse(await readFile(path, 'utf8'));

describe('readConfigLayers', () => {
  it('合并全局与项目层，保留未知字段', async () => {
    const { configPath, location } = await setup();
    await writeFile(
      configPath,
      JSON.stringify({
        model: 'a',
        custom: 1,
        providers: { p: { models: { m: { name: 'g' } } } },
      })
    );
    await writeFile(
      join(location, '.lane', 'lane.json'),
      JSON.stringify({ model: 'b', providers: { p: { models: { n: { name: 'p' } } } } })
    );

    const layers = readConfigLayers(configPath, location);
    expect(layers.global.model).toBe('a');
    expect(layers.project.model).toBe('b');
    expect(layers.merged.model).toBe('b');
    expect(layers.merged.custom).toBe(1);
    const models = (layers.merged.providers as any).p.models;
    expect(models.m.name).toBe('g');
    expect(models.n.name).toBe('p');
  });

  it('缺失层返回空对象，损坏 JSON 抛错', async () => {
    const { configPath, location } = await setup();
    expect(readConfigLayers(configPath, location)).toEqual({ global: {}, project: {}, merged: {} });

    await writeFile(configPath, '{ not json');
    expect(() => readConfigLayers(configPath, location)).toThrow(`配置解析失败：${configPath}`);
  });
});

describe('模型写入', () => {
  it('PUT 模型深合并并保留其他条目；null 删除 reasoningEffort', async () => {
    const { configPath } = await setup();
    await writeFile(
      configPath,
      JSON.stringify({
        providers: {
          p: {
            package: 'openai-compatible',
            settings: { baseURL: 'http://x', apiKey: 'k' },
            models: {
              m1: { name: '一', settings: { a: 1 }, reasoningEffort: 'high' },
              m2: { name: '二' },
            },
          },
        },
      })
    );

    writeModel(configPath, 'p', 'm1', {
      model: { name: '新', settings: { b: 2 }, reasoningEffort: null },
    });

    const config = await readJson(configPath);
    expect(config.providers.p.models.m1).toEqual({ name: '新', settings: { a: 1, b: 2 } });
    expect(config.providers.p.models.m2).toEqual({ name: '二' });
    expect(config.providers.p.settings).toEqual({ baseURL: 'http://x', apiKey: 'k' });
  });

  it('previousModelID 改名；省略 apiKey 保留旧值', async () => {
    const { configPath } = await setup();
    await writeFile(
      configPath,
      JSON.stringify({
        providers: {
          p: {
            settings: { baseURL: 'http://old', apiKey: 'secret' },
            models: { old: { name: '旧', capabilities: { input: ['text'] } } },
          },
        },
      })
    );

    writeModel(configPath, 'p', 'new', {
      previousModelID: 'old',
      provider: { settings: { baseURL: 'http://new' } },
      model: { name: '新' },
    });

    const config = await readJson(configPath);
    expect(config.providers.p.models.old).toBeUndefined();
    expect(config.providers.p.models.new).toEqual({ name: '新' });
    expect(config.providers.p.settings).toEqual({ baseURL: 'http://new', apiKey: 'secret' });
  });

  it('PATCH 要求条目存在，package 只接受 openai-compatible', async () => {
    const { configPath } = await setup();
    await writeFile(configPath, JSON.stringify({ providers: { p: { models: { m: {} } } } }));

    patchModel(configPath, 'p', 'm', { model: { name: '改' } });
    expect((await readJson(configPath)).providers.p.models.m.name).toBe('改');

    expect(() => patchModel(configPath, 'p', 'missing', { model: { name: 'x' } })).toThrow();
    expect(() => writeModel(configPath, 'p', 'm2', { provider: { package: 'other' } })).toThrow();
  });

  it('DELETE 最后一个模型时移除 provider', async () => {
    const { configPath } = await setup();
    await writeFile(
      configPath,
      JSON.stringify({
        providers: {
          p: { models: { m: { name: '一' } } },
          q: { models: { n: { name: '二' }, o: { name: '三' } } },
        },
      })
    );

    deleteModel(configPath, 'p', 'm');
    deleteModel(configPath, 'q', 'n');

    const config = await readJson(configPath);
    expect(config.providers.p).toBeUndefined();
    expect(config.providers.q.models).toEqual({ o: { name: '三' } });
  });

  it('损坏的全局 JSON 不写入', async () => {
    const { configPath } = await setup();
    await writeFile(configPath, '{ not json');

    expect(() => writeModel(configPath, 'p', 'm', { model: { name: 'x' } })).toThrow(
      `配置解析失败：${configPath}`
    );
    expect(() => deleteModel(configPath, 'p', 'm')).toThrow(`配置解析失败：${configPath}`);
    expect(await readFile(configPath, 'utf8')).toBe('{ not json');
  });
});

describe('配置路由', () => {
  async function start() {
    const { base, configPath, location } = await setup();
    const { token } = issueToken(60_000);
    const app = createLaneServer({
      token,
      databasePath: join(base, 'kernel.db'),
      configPath,
      defaultLocation: location,
    });
    const server = app.listen(0);
    await new Promise((r) => server.once('listening', r));
    const port = (server.address() as AddressInfo).port;
    return { server, configPath, location, token, baseUrl: `http://127.0.0.1:${port}` };
  }

  it('GET 分层读取，PUT 写入模型，非法 body 400', async () => {
    const { server, baseUrl, token } = await start();
    const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
    try {
      const put = await fetch(`${baseUrl}/v1/config/models/p/m`, {
        method: 'PUT',
        headers,
        body: JSON.stringify({ provider: { package: 'openai-compatible' }, model: { name: 'M' } }),
      });
      expect(put.status).toBe(200);

      const global = await (await fetch(`${baseUrl}/v1/config?layer=global`, { headers })).json();
      expect(global.config.providers.p.models.m.name).toBe('M');

      const merged = await (await fetch(`${baseUrl}/v1/config`, { headers })).json();
      expect(merged.config.providers.p.models.m.name).toBe('M');

      const bad = await fetch(`${baseUrl}/v1/config/models/p/m`, {
        method: 'PUT',
        headers,
        body: JSON.stringify({ model: { name: 1 } }),
      });
      expect(bad.status).toBe(400);
    } finally {
      server.close();
    }
  });

  it('PUT 非法 package 返回 400 且不写盘', async () => {
    const { server, baseUrl, token, configPath } = await start();
    const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
    try {
      const original = JSON.stringify({ model: 'keep' });
      await writeFile(configPath, original);
      const res = await fetch(`${baseUrl}/v1/config/models/p/m`, {
        method: 'PUT',
        headers,
        body: JSON.stringify({ provider: { package: 'other' } }),
      });
      expect(res.status).toBe(400);
      const body = await res.json();
      expect(body.code).toBe('invalid-request');
      expect(body.message).toMatch(/openai-compatible/);
      expect(await readFile(configPath, 'utf8')).toBe(original);
    } finally {
      server.close();
    }
  });

  it('PATCH 不存在的模型返回业务错误而非通用 500', async () => {
    const { server, baseUrl, token } = await start();
    const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
    try {
      const res = await fetch(`${baseUrl}/v1/config/models/p/missing`, {
        method: 'PATCH',
        headers,
        body: JSON.stringify({ model: { name: 'x' } }),
      });
      expect(res.status).toBe(400);
      const body = await res.json();
      expect(body.code).toBe('invalid-request');
      expect(body.message).toBe('模型不存在');
    } finally {
      server.close();
    }
  });

  it('CORS 允许 PUT 与 PATCH', async () => {
    const { server, baseUrl } = await start();
    try {
      const res = await fetch(`${baseUrl}/v1/config`, {
        method: 'OPTIONS',
        headers: { Origin: 'http://localhost:5173' },
      });
      const methods = res.headers.get('access-control-allow-methods') ?? '';
      expect(methods).toContain('PUT');
      expect(methods).toContain('PATCH');
    } finally {
      server.close();
    }
  });
});
