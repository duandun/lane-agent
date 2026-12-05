import { describe, expect, it } from 'vitest';
import type { AddressInfo } from 'node:net';
import { chmod, mkdir, mkdtemp, readFile, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createLaneServer, issueToken } from '../src/server';
import {
  deleteAgent,
  deleteModel,
  ensureIdentity,
  patchModel,
  readConfigLayers,
  seedAgents,
  writeAgent,
  writeModel,
} from '../src/config/api';
import { DEFAULT_AGENTS, LANE_IDENTITY } from '../src/agent/defaults';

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

  it('合并 instructions 时按全局、项目顺序拼接并去重', async () => {
    const { configPath, location } = await setup();
    await writeFile(configPath, JSON.stringify({ instructions: ['a.md', 'shared.md'] }));
    await writeFile(
      join(location, '.lane', 'lane.json'),
      JSON.stringify({ instructions: ['shared.md', 'b.md'] })
    );

    const layers = readConfigLayers(configPath, location);
    expect(layers.merged.instructions).toEqual(['a.md', 'shared.md', 'b.md']);
  });

  it('缺失层返回空对象，损坏 JSON 抛错', async () => {
    const { configPath, location } = await setup();
    expect(readConfigLayers(configPath, location)).toEqual({ global: {}, project: {}, merged: {} });

    await writeFile(configPath, '{ not json');
    expect(() => readConfigLayers(configPath, location)).toThrow('配置解析失败');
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
    expect(config.providers.p.models.new).toEqual({
      name: '新',
      capabilities: { input: ['text'] },
    });
    expect(config.providers.p.settings).toEqual({ baseURL: 'http://new', apiKey: 'secret' });
  });

  it('改名继承旧模型的自定义字段，显式 null 仍删除', async () => {
    const { configPath } = await setup();
    await writeFile(
      configPath,
      JSON.stringify({
        providers: {
          p: {
            models: {
              old: {
                name: '旧',
                reasoningEffort: 'high',
                limit: { context: 100000, output: 8192 },
                cost: { input: 1, output: 2 },
                modelID: 'deepseek-chat',
              },
            },
          },
        },
      })
    );

    writeModel(configPath, 'p', 'new', { previousModelID: 'old', model: { name: '新' } });

    const config = await readJson(configPath);
    expect(config.providers.p.models.old).toBeUndefined();
    expect(config.providers.p.models.new).toEqual({
      name: '新',
      reasoningEffort: 'high',
      limit: { context: 100000, output: 8192 },
      cost: { input: 1, output: 2 },
      modelID: 'deepseek-chat',
    });

    writeModel(configPath, 'p', 'newer', {
      previousModelID: 'new',
      model: { reasoningEffort: null },
    });
    const renamed = await readJson(configPath);
    expect(renamed.providers.p.models.newer.reasoningEffort).toBeUndefined();
    expect(renamed.providers.p.models.newer.limit).toEqual({ context: 100000, output: 8192 });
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
      '配置解析失败'
    );
    expect(() => deleteModel(configPath, 'p', 'm')).toThrow('配置解析失败');
    expect(await readFile(configPath, 'utf8')).toBe('{ not json');
  });

  // Windows 的 chmod 语义不同，权限保留只在 POSIX 上验证。
  (process.platform === 'win32' ? it.skip : it)('写回配置时保留原文件权限', async () => {
    const { configPath } = await setup();
    await writeFile(configPath, JSON.stringify({ providers: {} }));
    await chmod(configPath, 0o600);

    writeModel(configPath, 'p', 'm', { model: { name: 'M' } });

    expect((await stat(configPath)).mode & 0o777).toBe(0o600);
  });
});

describe('角色写入', () => {
  it('seed 只写入缺失角色，不覆盖已有 id，返回写入数量', async () => {
    const { location } = await setup();
    const projectPath = join(location, '.lane', 'lane.json');
    await writeFile(
      projectPath,
      JSON.stringify({
        agents: {
          'code-reviewer': { mode: 'primary', description: '自定义', system: '自定义' },
          custom: { mode: 'primary', system: 'x' },
        },
      })
    );

    expect(seedAgents(location)).toBe(DEFAULT_AGENTS.length - 1);
    const config = await readJson(projectPath);
    expect(config.agents['code-reviewer']).toEqual({
      mode: 'primary',
      description: '自定义',
      system: '自定义',
    });
    expect(config.agents.custom).toEqual({ mode: 'primary', system: 'x' });
    for (const template of DEFAULT_AGENTS.filter((agent) => agent.id !== 'code-reviewer')) {
      expect(config.agents[template.id]).toEqual({
        mode: 'primary',
        description: template.description,
        system: template.system,
      });
    }
    expect(seedAgents(location)).toBe(0);
  });

  it('PUT 角色支持 previousID 改名、null 删字段，删除默认角色时清理 default_agent', async () => {
    const { location } = await setup();
    const projectPath = join(location, '.lane', 'lane.json');
    await writeFile(
      projectPath,
      JSON.stringify({
        default_agent: 'old',
        agents: { old: { mode: 'primary', description: '旧', system: '旧' } },
      })
    );

    writeAgent(location, 'new', {
      previousID: 'old',
      description: '新',
      system: '新',
      model: 'p/m',
    });
    let config = await readJson(projectPath);
    expect(config.agents.old).toBeUndefined();
    expect(config.agents.new).toEqual({
      mode: 'primary',
      description: '新',
      system: '新',
      model: 'p/m',
    });
    expect(config.default_agent).toBe('old');

    writeAgent(location, 'new', { description: null });
    config = await readJson(projectPath);
    expect(config.agents.new).toEqual({ mode: 'primary', system: '新', model: 'p/m' });

    await writeFile(
      projectPath,
      JSON.stringify({
        default_agent: 'other',
        agents: { new: { mode: 'primary' }, other: { mode: 'primary' } },
      })
    );
    deleteAgent(location, 'other');
    config = await readJson(projectPath);
    expect(config.agents.other).toBeUndefined();
    expect(config.agents.new).toEqual({ mode: 'primary' });
    expect(config.default_agent).toBeUndefined();
  });

  it('identity 幂等：文件存在不覆盖，instructions 不重复追加', async () => {
    const { configPath } = await setup();
    const identityPath = join(dirname(configPath), 'lane-identity.md');

    expect(ensureIdentity(configPath)).toBe(identityPath);
    expect(await readFile(identityPath, 'utf8')).toBe(LANE_IDENTITY);
    expect((await readJson(configPath)).instructions).toEqual([identityPath]);

    await writeFile(identityPath, '自定义身份');
    expect(ensureIdentity(configPath)).toBe(identityPath);
    expect(await readFile(identityPath, 'utf8')).toBe('自定义身份');
    expect((await readJson(configPath)).instructions).toEqual([identityPath]);
  });
});

describe('配置路由', () => {
  async function start() {
    const { base, configPath, location } = await setup();
    const { token } = issueToken(60_000);
    const app = await createLaneServer({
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

  it('GET 损坏配置返回业务错误且不泄露绝对路径', async () => {
    const { server, baseUrl, token, configPath } = await start();
    await writeFile(configPath, '{ not json');
    try {
      const res = await fetch(`${baseUrl}/v1/config`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      expect(res.status).toBe(500);
      const body = await res.json();
      expect(body.code).toBe('internal');
      expect(body.message).toBe('配置解析失败');
      expect(body.message).not.toContain(configPath);
    } finally {
      server.close();
    }
  });

  it('角色与身份路由：模板、seed、PUT/DELETE、identity', async () => {
    const { server, baseUrl, token, location, configPath } = await start();
    const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
    const q = `?location=${encodeURIComponent(location)}`;
    try {
      const templates = await (await fetch(`${baseUrl}/v1/agents/templates`, { headers })).json();
      expect(templates.data).toHaveLength(DEFAULT_AGENTS.length);
      expect(templates.data[0]).toMatchObject({ id: 'code-reviewer', name: '代码审查员' });

      const seeded = await (
        await fetch(`${baseUrl}/v1/config/agents/seed${q}`, { method: 'POST', headers })
      ).json();
      expect(seeded.seeded).toBe(DEFAULT_AGENTS.length);

      const put = await fetch(`${baseUrl}/v1/config/agents/custom${q}`, {
        method: 'PUT',
        headers,
        body: JSON.stringify({ description: 'D', system: 'S' }),
      });
      expect(put.status).toBe(200);
      const project = await (
        await fetch(`${baseUrl}/v1/config?layer=project${q}`, { headers })
      ).json();
      expect(project.config.agents.custom).toEqual({
        mode: 'primary',
        description: 'D',
        system: 'S',
      });

      const bad = await fetch(`${baseUrl}/v1/config/agents/custom${q}`, {
        method: 'PUT',
        headers,
        body: JSON.stringify({ description: 1 }),
      });
      expect(bad.status).toBe(400);

      const del = await fetch(`${baseUrl}/v1/config/agents/custom${q}`, {
        method: 'DELETE',
        headers,
      });
      expect(del.status).toBe(200);
      const after = await (
        await fetch(`${baseUrl}/v1/config?layer=project${q}`, { headers })
      ).json();
      expect(after.config.agents.custom).toBeUndefined();

      const identity = await fetch(`${baseUrl}/v1/config/identity`, {
        method: 'POST',
        headers,
      });
      expect(identity.status).toBe(200);
      expect((await identity.json()).path).toBe(join(dirname(configPath), 'lane-identity.md'));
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
