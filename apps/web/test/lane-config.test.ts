import { describe, expect, it, vi } from 'vitest';
import type { Client } from '@core/lib/client';
import {
  deleteAgentConfig,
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
