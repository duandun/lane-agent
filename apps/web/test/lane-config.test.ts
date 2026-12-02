import { describe, expect, it } from 'vitest';
import type { Client } from '@core/lib/client';
import {
  LANE_IDENTITY_PATH,
  configuredModelValues,
  seedLaneIdentity,
  withModelReasoningEffort,
} from '@core/lib/laneConfig';

/** 内存文件系统，记录调用顺序，模拟 LaneClient 的 file 接口。 */
function fakeClient(files: Record<string, string>) {
  const calls: string[] = [];
  const client = {
    file: {
      read: async ({ path }: { path: string }) => {
        calls.push(`read:${path}`);
        const text = files[path];
        if (text === undefined) {
          throw Object.assign(new Error(`missing ${path}`), { code: 'not-found' });
        }
        return text;
      },
      write: async ({ path, content }: { path: string; content: string }) => {
        calls.push(`write:${path}`);
        files[path] = content;
      },
    },
  };
  return { client: client as unknown as Client, calls };
}

describe('configuredModelValues', () => {
  it('列出所有 provider 下的模型，没有配置时返回空数组', () => {
    expect(configuredModelValues({})).toEqual([]);
    expect(configuredModelValues({ providers: { empty: {} } })).toEqual([]);
    expect(
      configuredModelValues({
        providers: {
          'custom-a': { models: { one: {}, two: {} } },
          'custom-b': { models: { three: {} } },
        },
      })
    ).toEqual(['custom-a/one', 'custom-a/two', 'custom-b/three']);
  });
});

describe('withModelReasoningEffort', () => {
  it('写入/清除模型级 reasoningEffort，保留其它模型字段', () => {
    const config = { providers: { p: { models: { m: { name: 'M' } } } } };
    withModelReasoningEffort(config, 'p', 'm', 'high');
    expect(config.providers.p.models.m).toEqual({ name: 'M', reasoningEffort: 'high' });
    withModelReasoningEffort(config, 'p', 'm', 'auto');
    expect(config.providers.p.models.m).toEqual({ name: 'M' });
  });
});

describe('seedLaneIdentity', () => {
  it('先写 .lane 身份文件，再把相对路径加进 .lane/lane.json', async () => {
    const files: Record<string, string> = {};
    const { client, calls } = fakeClient(files);

    await seedLaneIdentity(client, '/work');

    expect(files[LANE_IDENTITY_PATH]).toContain('Lane');
    expect(JSON.parse(files['.lane/lane.json']).instructions).toEqual([LANE_IDENTITY_PATH]);
    expect(calls).toEqual([`read:${LANE_IDENTITY_PATH}`, `write:${LANE_IDENTITY_PATH}`, 'read:.lane/lane.json', 'write:.lane/lane.json']);
  });

  it('保留已有 instructions 和用户改过的身份文件', async () => {
    const files: Record<string, string> = {
      '.lane/lane.json': JSON.stringify({ instructions: ['./team.md', LANE_IDENTITY_PATH] }),
      [LANE_IDENTITY_PATH]: '自定义介绍',
    };
    const { client, calls } = fakeClient(files);

    await seedLaneIdentity(client, '/work');

    expect(JSON.parse(files['.lane/lane.json']).instructions).toEqual([
      './team.md',
      LANE_IDENTITY_PATH,
    ]);
    expect(files[LANE_IDENTITY_PATH]).toBe('自定义介绍');
    expect(calls).toEqual([`read:${LANE_IDENTITY_PATH}`, 'read:.lane/lane.json']);
  });
});
