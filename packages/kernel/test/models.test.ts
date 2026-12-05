import { afterEach, describe, expect, it } from 'vitest';
import { catalog, defaultModelRef, selectModel, type ModelEntry } from '../src/agent/models';
import type { LaneConfig } from '../src/config';

const provider = (overrides: Record<string, unknown> = {}) => ({
  package: 'openai-compatible',
  settings: { baseURL: 'http://test', apiKey: 'k' },
  models: { m: {} },
  ...overrides,
});

describe('catalog', () => {
  afterEach(() => {
    delete process.env.LANE_TEST_KEY;
  });

  it('收录所有供应商，package 交给 adapter 判断', () => {
    const config: LaneConfig = {
      providers: {
        good: provider(),
        bad: provider({ package: 'anthropic', settings: { baseURL: 'http://x', apiKey: 'k' } }),
      },
    };
    const entries = catalog(config);
    expect(entries.map((entry) => entry.info.provider)).toEqual(['good', 'bad']);
    expect(entries.find((entry) => entry.info.provider === 'bad')?.package).toBe('anthropic');
  });

  it('缺少 baseURL/apiKey 的条目仍进入目录，由 adapter 决定', () => {
    const config: LaneConfig = {
      providers: {
        noUrl: provider({ settings: { apiKey: 'k' } }),
        noKey: provider({ settings: { baseURL: 'http://x' } }),
        fromEnv: provider({
          settings: { baseURL: 'http://x' },
          env: ['LANE_TEST_KEY'],
        }),
      },
    };
    process.env.LANE_TEST_KEY = 'env-key';
    const byProvider = new Map(catalog(config).map((entry) => [entry.info.provider, entry]));
    expect([...byProvider.keys()].sort()).toEqual(['fromEnv', 'noKey', 'noUrl']);
    expect(byProvider.get('noUrl')?.baseURL).toBeUndefined();
    expect(byProvider.get('noKey')?.apiKey).toBeUndefined();
    expect(byProvider.get('fromEnv')?.apiKey).toBe('env-key');
  });

  it('元数据优先级：模型配置 > 静态表 > 默认', () => {
    const config: LaneConfig = {
      providers: {
        p: provider({
          models: {
            'gpt-4.1': {},
            custom: {
              name: '自定义',
              limit: { context: 1000, output: 100 },
              reasoningEffort: 'high',
            },
            unknown: {},
          },
        }),
      },
    };
    const byId = new Map(catalog(config).map((entry) => [entry.info.id, entry]));
    expect(byId.get('gpt-4.1')?.info.limit.context).toBe(1_000_000);
    expect(byId.get('custom')).toMatchObject({
      info: { name: '自定义', limit: { context: 1000, output: 100 }, reasoningEffort: 'high' },
    });
    expect(byId.get('unknown')?.info).toMatchObject({
      name: 'unknown',
      limit: { context: 200_000, output: 50_000 },
      cost: { input: 0, output: 0 },
    });
  });

  it('modelID 作为真正传给上游的 id', () => {
    const config: LaneConfig = {
      providers: { p: provider({ models: { alias: { modelID: 'real-model' } } }) },
    };
    const [entry] = catalog(config);
    expect(entry.info.id).toBe('alias');
    expect(entry.upstreamID).toBe('real-model');
  });
});

describe('selectModel / defaultModelRef', () => {
  const entries: ModelEntry[] = catalog({
    providers: { p: provider({ models: { a: {}, b: {} } }) },
  });

  it('按 ref 命中或返回 undefined', () => {
    expect(selectModel(entries, { providerID: 'p', id: 'a' })?.info.id).toBe('a');
    expect(selectModel(entries, { providerID: 'p', id: 'missing' })).toBeUndefined();
  });

  it('默认顺序：agent.model → config.model → 优先 openai-compatible', () => {
    expect(
      defaultModelRef(
        { providers: { p: provider({ models: { a: {}, b: {} } }) } },
        { model: { providerID: 'p', id: 'b' } }
      )
    ).toEqual({ providerID: 'p', id: 'b' });
    expect(
      defaultModelRef({ providers: { p: provider({ models: { a: {}, b: {} } }) }, model: 'p/b' })
    ).toEqual({ providerID: 'p', id: 'b' });
    expect(defaultModelRef({ providers: { p: provider({ models: { a: {}, b: {} } }) } })).toEqual({
      providerID: 'p',
      id: 'a',
    });
    expect(
      defaultModelRef({
        providers: {
          plugin: provider({
            package: 'anthropic',
            settings: { baseURL: 'http://p', apiKey: 'k' },
            models: { x: {} },
          }),
          local: provider({ models: { m: {} } }),
        },
      })
    ).toEqual({ providerID: 'local', id: 'm' });
    expect(
      defaultModelRef({
        providers: {
          openaiNoKey: provider({ settings: { baseURL: 'http://x' } }),
          plugin: provider({
            package: 'anthropic',
            settings: { baseURL: 'http://p', apiKey: 'k' },
            models: { x: {} },
          }),
        },
      })
    ).toEqual({ providerID: 'plugin', id: 'x' });
  });
});
