import { describe, expect, it } from 'vitest';
import { listAgents, resolveAgent } from '../src/agent/agents';
import type { LaneConfig } from '../src/config';

const config: LaneConfig = {
  agents: {
    build: { description: '默认', system: '你是构建角色' },
    hidden: { hidden: true, system: '不该出现' },
    child: { mode: 'subagent', system: '不该出现' },
    withModel: { model: 'p/m' },
    objectModel: { model: { providerID: 'p', model: 'n' } },
  },
  default_agent: 'build',
};

describe('listAgents', () => {
  it('过滤 hidden 与 subagent', () => {
    expect(listAgents(config).map((agent) => agent.id)).toEqual([
      'build',
      'withModel',
      'objectModel',
    ]);
  });

  it('name 缺省用 id', () => {
    expect(listAgents(config)[0]).toMatchObject({
      id: 'build',
      name: 'build',
      description: '默认',
    });
  });
});

describe('resolveAgent', () => {
  it('解析字符串与对象形式的 model', () => {
    expect(resolveAgent(config, 'withModel')?.model).toEqual({ providerID: 'p', id: 'm' });
    expect(resolveAgent(config, 'objectModel')?.model).toEqual({ providerID: 'p', id: 'n' });
  });

  it('没有 default_agent 时默认第一个可用角色', () => {
    const noDefault = { agents: { b: { system: 'B' }, a: { system: 'A' } } };
    expect(resolveAgent(noDefault)?.info.id).toBe('b');
  });

  it('读取 agent.steps，非法值忽略', () => {
    expect(resolveAgent({ agents: { a: { steps: 7 } } })?.steps).toBe(7);
    expect(resolveAgent({ agents: { a: { steps: 0 } } })?.steps).toBeUndefined();
    expect(resolveAgent({ agents: { a: { steps: 1.5 } } })?.steps).toBeUndefined();
  });

  it('未指定 id 时用 default_agent，未知 id 返回 undefined', () => {
    expect(resolveAgent(config)?.info.id).toBe('build');
    expect(resolveAgent(config)?.system).toBe('你是构建角色');
    expect(resolveAgent(config, 'missing')).toBeUndefined();
    expect(resolveAgent(config, 'hidden')).toBeUndefined();
  });
});
