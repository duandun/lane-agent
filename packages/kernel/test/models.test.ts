import { afterEach, describe, expect, it } from 'vitest';
import type { LanguageModel } from 'ai';
import { catalog, selectRunModel, supportedEntries } from '../src/agent/models';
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

describe('selectRunModel / supportedEntries', () => {
  const model = { provider: 'fake' } as unknown as LanguageModel;
  const base = { providers: { p: provider({ models: { a: {}, b: {} } }) } };

  it('显式 ref 命中并创建模型', () => {
    expect(
      selectRunModel({
        config: base,
        modelRef: { providerID: 'p', id: 'b' },
        resolveModel: () => model,
      })
    ).toMatchObject({ ok: true, entry: { info: { id: 'b' } }, model });
  });

  it('agent.model / config.model 优先于目录默认', () => {
    expect(
      selectRunModel({
        config: base,
        agent: { model: { providerID: 'p', id: 'b' } },
        resolveModel: () => model,
      })
    ).toMatchObject({ entry: { info: { id: 'b' } } });
    expect(
      selectRunModel({
        config: { ...base, model: 'p/b' },
        resolveModel: () => model,
      })
    ).toMatchObject({ entry: { info: { id: 'b' } } });
  });

  it('显式 ref 不存在或 adapter 创建失败时给出原因', () => {
    expect(
      selectRunModel({
        config: base,
        modelRef: { providerID: 'p', id: 'missing' },
        resolveModel: () => model,
      })
    ).toEqual({ ok: false, reason: 'model-not-found' });
    expect(
      selectRunModel({
        config: base,
        modelRef: { providerID: 'p', id: 'a' },
        resolveModel: () => undefined,
      })
    ).toEqual({ ok: false, reason: 'model-unavailable' });
    expect(selectRunModel({ config: base })).toEqual({ ok: false, reason: 'no-model' });
  });

  it('默认选择跳过 supports=false 的条目，只返回可创建的模型', () => {
    const config = {
      providers: {
        plugin: provider({
          package: 'anthropic',
          settings: { baseURL: 'http://p', apiKey: 'k' },
          models: { x: {} },
        }),
        local: provider({ models: { m: {} } }),
      },
    };
    const selected = selectRunModel({
      config,
      supportsModel: (entry) => entry.info.provider === 'local',
      resolveModel: (entry) => (entry.info.provider === 'local' ? model : undefined),
    });
    expect(selected).toMatchObject({
      ok: true,
      entry: { info: { provider: 'local', id: 'm' } },
      model,
    });
  });

  it('supportedEntries 与列表使用同一个 supports 判定', () => {
    const entries = catalog({
      providers: {
        a: provider({ models: { x: {} } }),
        b: provider({
          package: 'anthropic',
          settings: { baseURL: 'http://x', apiKey: 'k' },
          models: { y: {} },
        }),
      },
    });
    expect(supportedEntries(entries, (entry) => entry.info.provider === 'a')).toHaveLength(1);
    expect(supportedEntries(entries)).toHaveLength(entries.length);
  });
});
