import { describe, expect, it, vi } from 'vitest';
import type { AgentTemplate } from '@lane/lane-protocol';
import type { Client } from '@core/lib/client';
import {
  deleteAgentConfig,
  mergeAgentTemplates,
  saveAgentConfig,
  seedDefaultAgents,
  seedLaneIdentity,
} from '@core/lib/laneConfig';

/** 只实现 config 命名空间的 Client，任何遗留的 file 调用都会直接报错。 */
function fakeClient() {
  const config = {
    read: vi.fn(async () => ({ config: {} })),
    putModel: vi.fn(async () => undefined),
    patchModel: vi.fn(async () => undefined),
    deleteModel: vi.fn(async () => undefined),
    agentTemplates: vi.fn(async () => ({ data: [] })),
    putAgent: vi.fn(async () => undefined),
    deleteAgent: vi.fn(async () => undefined),
    seedAgents: vi.fn(async () => ({ seeded: 0 })),
    ensureIdentity: vi.fn(async () => ({ path: '/data/lane-identity.md' })),
  };
  return { client: { config } as unknown as Client, config };
}

describe('seedLaneIdentity', () => {
  it('调用内核 ensureIdentity，不在客户端读写文件', async () => {
    const { client, config } = fakeClient();

    await seedLaneIdentity(client);

    expect(config.ensureIdentity).toHaveBeenCalledTimes(1);
    expect(config.read).not.toHaveBeenCalled();
  });
});

describe('seedDefaultAgents', () => {
  it('把 location 交给内核 seedAgents', async () => {
    const { client, config } = fakeClient();

    await seedDefaultAgents(client, '/work');

    expect(config.seedAgents).toHaveBeenCalledWith({ location: '/work' });
  });

  it('location 为空时不传目录，交给内核默认目录', async () => {
    const { client, config } = fakeClient();

    await seedDefaultAgents(client, '');

    expect(config.seedAgents).toHaveBeenCalledWith(undefined);
  });
});

describe('saveAgentConfig', () => {
  it('调用 putAgent，previousID 透传，空字段用 null 删除', async () => {
    const { client, config } = fakeClient();

    await saveAgentConfig(
      client,
      '/work',
      { id: 'reviewer', description: '审查', system: '', model: 'p/m' },
      'old-id'
    );

    expect(config.putAgent).toHaveBeenCalledWith({
      location: '/work',
      id: 'reviewer',
      previousID: 'old-id',
      description: '审查',
      system: null,
      model: 'p/m',
    });
  });

  it('previousID 与 id 相同时不传', async () => {
    const { client, config } = fakeClient();

    await saveAgentConfig(client, '/work', {
      id: 'reviewer',
      description: '',
      system: '提示词',
      model: '',
    });

    expect(config.putAgent).toHaveBeenCalledWith({
      location: '/work',
      id: 'reviewer',
      previousID: undefined,
      description: null,
      system: '提示词',
      model: null,
    });
  });
});

describe('deleteAgentConfig', () => {
  it('调用 deleteAgent', async () => {
    const { client, config } = fakeClient();

    await deleteAgentConfig(client, '/work', 'reviewer');

    expect(config.deleteAgent).toHaveBeenCalledWith({ location: '/work', id: 'reviewer' });
  });
});

describe('mergeAgentTemplates', () => {
  const templates: AgentTemplate[] = [
    {
      id: 'code-reviewer',
      name: '代码审查员',
      description: '审查改动',
      system: '你是审查员',
    },
    { id: 'tech-writer', name: '技术写手', description: '写文档', system: '你是写手' },
  ];

  it('内核播种的角色 name 为 id，用模板名和描述显示', () => {
    const merged = mergeAgentTemplates(
      [{ id: 'code-reviewer', name: 'code-reviewer', description: '审查改动' }],
      templates
    );

    expect(merged.map((agent) => agent.id)).toEqual(['code-reviewer', 'tech-writer']);
    expect(merged[0]).toMatchObject({
      id: 'code-reviewer',
      name: '代码审查员',
      description: '审查改动',
    });
  });

  it('自定义角色保留自身 name，模板列表里没有的不被覆盖', () => {
    const merged = mergeAgentTemplates(
      [{ id: 'reviewer', name: '我的审查员', description: '自定义' }],
      templates
    );

    expect(merged.find((agent) => agent.id === 'reviewer')).toMatchObject({
      name: '我的审查员',
      description: '自定义',
    });
  });

  it('角色已有自己的描述时优先保留，模板只补名字', () => {
    const merged = mergeAgentTemplates(
      [{ id: 'code-reviewer', name: 'code-reviewer', description: '改过的描述' }],
      templates
    );

    expect(merged[0]).toMatchObject({
      name: '代码审查员',
      description: '改过的描述',
    });
  });
});
