import { describe, expect, it } from 'vitest';
import type { LanguageModel } from 'ai';
import type { LaneConfig } from '../src/config';
import { resolveRunTarget } from '../src/agent/runTarget';

const config: LaneConfig = {
  providers: {
    p: {
      package: 'openai-compatible',
      settings: { baseURL: 'http://x', apiKey: 'k' },
      models: { m: {} },
    },
  },
};
const model = {} as LanguageModel;

describe('resolveRunTarget', () => {
  it('未知角色返回 400', () => {
    expect(resolveRunTarget({ config, agentID: 'missing' })).toMatchObject({
      ok: false,
      failure: { status: 400, code: 'invalid-request', message: '角色不存在' },
    });
  });

  it('模型不存在 / 不可用 / 没有可用模型', () => {
    expect(
      resolveRunTarget({
        config,
        modelRef: { providerID: 'p', id: 'x' },
        resolveModel: () => model,
      })
    ).toMatchObject({ ok: false, failure: { status: 400, message: '模型不存在' } });
    expect(
      resolveRunTarget({
        config,
        modelRef: { providerID: 'p', id: 'm' },
        resolveModel: () => undefined,
      })
    ).toMatchObject({ ok: false, failure: { status: 400, message: '模型不可用' } });
    expect(resolveRunTarget({ config, resolveModel: () => undefined })).toMatchObject({
      ok: false,
      failure: { status: 500, message: '没有可用模型' },
    });
  });

  it('成功返回 agent / entry / model', () => {
    expect(
      resolveRunTarget({
        config,
        modelRef: { providerID: 'p', id: 'm' },
        resolveModel: () => model,
      })
    ).toMatchObject({ ok: true, entry: { info: { provider: 'p', id: 'm' } }, model });
  });

  it('agent.model 优先', () => {
    const configWithAgent: LaneConfig = { ...config, agents: { a: { model: 'p/m' } } };
    expect(
      resolveRunTarget({ config: configWithAgent, agentID: 'a', resolveModel: () => model })
    ).toMatchObject({ ok: true, agent: { info: { id: 'a' } }, entry: { info: { id: 'm' } } });
  });
});
