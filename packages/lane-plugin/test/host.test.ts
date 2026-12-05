import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import type { PluginRegistryKey } from '../src/capabilities';
import {
  createPluginHost,
  loadProfilePlugins,
  mergePluginConfig,
  PLUGIN_API_VERSION,
  type LanePlugin,
  type PluginContext,
  type PluginTool,
  type SkillSource,
} from '../src/index';

function tool(name: string, description = name): PluginTool {
  return {
    name,
    description,
    schema: z.any(),
    requiresPermission: false,
    execute: async () => ({}),
  };
}

function plugin(
  id: string,
  setup: (ctx: PluginContext, config: unknown) => void,
  manifest: Partial<LanePlugin['manifest']> = {},
  dispose?: () => void
): LanePlugin {
  return {
    manifest: {
      id,
      version: '0.1.0',
      apiVersion: PLUGIN_API_VERSION,
      kinds: ['tool'],
      permissions: [],
      ...manifest,
    },
    setup,
    dispose,
  };
}

describe('createPluginHost', () => {
  it('加载工具插件并按运行时上下文解析工具', () => {
    const host = createPluginHost();
    const result = host.load(
      plugin('test.tools', (ctx) => {
        ctx.tools.register({
          name: 'demo',
          create: ({ root }) => tool('demo', root),
        });
      })
    );

    expect(result).toEqual({ ok: true });
    const tools = host.resolveTools({ root: '/workspace', sessionID: 's1' });
    expect(tools.demo.description).toBe('/workspace');
  });

  it('卸载插件会撤销工具、事件监听并调用 dispose', () => {
    const host = createPluginHost();
    const handler = vi.fn();
    const dispose = vi.fn();
    host.load(
      plugin(
        'test.tools',
        (ctx) => {
          ctx.tools.register({ name: 'demo', create: () => tool('demo') });
          ctx.events.on('ping', handler);
        },
        {},
        dispose
      )
    );

    host.emit('ping', 1);
    expect(handler).toHaveBeenCalledTimes(1);

    expect(host.unload('test.tools')).toBe(true);
    expect(host.unload('test.tools')).toBe(false);
    expect(dispose).toHaveBeenCalledTimes(1);
    expect(host.resolveTools({ root: '/workspace' })).toEqual({});

    host.emit('ping', 2);
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it('close 卸载全部插件并清空事件监听', () => {
    const host = createPluginHost();
    const disposed = vi.fn();
    let hits = 0;
    host.load(
      plugin(
        'close.tool',
        (ctx) => ctx.tools.register({ name: 'close-tool', create: () => tool('close-tool') }),
        {},
        disposed
      )
    );
    host.load(plugin('close.listener', (ctx) => ctx.events.on('ping', () => (hits += 1))));

    expect(host.snapshot().plugins).toHaveLength(2);
    host.close();
    host.close();

    expect(host.snapshot().plugins).toEqual([]);
    expect(host.resolveTools({ root: '/tmp' })).toEqual({});
    expect(disposed).toHaveBeenCalledOnce();
    host.emit('ping');
    expect(hits).toBe(0);
  });

  it('六种能力都走同一条注册/撤销/诊断路径', () => {
    const cases: Array<{
      kind: 'tool' | 'model' | 'view' | 'policy' | 'skill-source' | 'storage';
      setup: (ctx: PluginContext) => void;
      snapshot: PluginRegistryKey;
      label: string;
    }> = [
      {
        kind: 'tool',
        setup: (ctx) => ctx.tools.register({ name: 'cap-tool', create: () => tool('cap-tool') }),
        snapshot: 'tools',
        label: 'cap-tool',
      },
      {
        kind: 'model',
        setup: (ctx) =>
          ctx.models.register({ id: 'cap-model', supports: () => true, create: () => undefined }),
        snapshot: 'models',
        label: 'cap-model',
      },
      {
        kind: 'view',
        setup: (ctx) =>
          ctx.views.register({
            kind: 'cap-view',
            version: 1,
            surface: 'card',
            propsSchema: z.any(),
          }),
        snapshot: 'views',
        label: 'cap-view',
      },
      {
        kind: 'policy',
        setup: (ctx) => ctx.policy.register({ id: 'cap-policy', requiresApproval: () => false }),
        snapshot: 'policy',
        label: 'cap-policy',
      },
      {
        kind: 'skill-source',
        setup: (ctx) =>
          ctx.skills.register({
            id: 'cap-skill',
            list: () => [],
            save: async () => ({ ok: true, path: 'x' }),
            resolve: async () => [],
          }),
        snapshot: 'skills',
        label: 'cap-skill',
      },
      {
        kind: 'storage',
        setup: (ctx) =>
          ctx.storage.register({ id: 'cap-storage', open: async () => ({}) as never }),
        snapshot: 'storage',
        label: 'cap-storage',
      },
    ];

    for (const testCase of cases) {
      const host = createPluginHost();
      const id = `capability.${testCase.kind}`;
      expect(host.load(plugin(id, testCase.setup, { kinds: [testCase.kind] })).ok).toBe(true);
      expect(host.snapshot().plugins[0].registrations[testCase.snapshot]).toEqual([testCase.label]);
      host.unload(id);
      expect(host.snapshot().plugins).toEqual([]);
    }
  });

  it('API 版本不兼容时拒绝加载且不注册工具', () => {
    const host = createPluginHost();
    const result = host.load(
      plugin(
        'test.tools',
        (ctx) => {
          ctx.tools.register({ name: 'demo', create: () => tool('demo') });
        },
        { apiVersion: '2' }
      )
    );

    expect(result.ok).toBe(false);
    expect(host.snapshot().plugins[0]).toMatchObject({
      id: 'test.tools',
      status: 'failed',
    });
    expect(host.resolveTools({ root: '/workspace' })).toEqual({});
  });

  it('重复插件 id 被拒绝', () => {
    const host = createPluginHost();
    host.load(plugin('test.tools', () => {}));

    const result = host.load(plugin('test.tools', () => {}));
    expect(result.ok).toBe(false);
    expect(host.snapshot().plugins).toHaveLength(1);
  });

  it('缺失依赖时拒绝加载，依赖满足后可以加载', () => {
    const host = createPluginHost();
    const child = (): LanePlugin =>
      plugin('test.child', () => {}, { dependencies: { 'test.base': '^0.1.0' } });

    expect(host.load(child()).ok).toBe(false);

    host.load(plugin('test.base', () => {}));
    expect(host.load(child()).ok).toBe(true);
  });

  it('setup 失败会回滚已注册项，且不影响其他插件', () => {
    const host = createPluginHost();
    const bad = host.load(
      plugin('test.bad', (ctx) => {
        ctx.tools.register({ name: 'broken', create: () => tool('broken') });
        throw new Error('boom');
      })
    );
    expect(bad.ok).toBe(false);
    expect(host.resolveTools({ root: '/workspace' })).toEqual({});

    host.load(
      plugin('test.good', (ctx) => {
        ctx.tools.register({ name: 'good', create: () => tool('good') });
      })
    );
    expect(Object.keys(host.resolveTools({ root: '/workspace' }))).toEqual(['good']);
    expect(
      host
        .snapshot()
        .plugins.map((item) => item.status)
        .sort()
    ).toEqual(['failed', 'loaded']);
  });

  it('配置按 manifest schema 校验后传给 setup', () => {
    const seen: unknown[] = [];
    const manifest = { configSchema: z.object({ count: z.number() }) };
    const setup = (_ctx: PluginContext, config: unknown) => {
      seen.push(config);
    };

    const invalidHost = createPluginHost();
    expect(invalidHost.load(plugin('test.cfg', setup, manifest), { count: 'nope' }).ok).toBe(false);

    const host = createPluginHost();
    expect(host.load(plugin('test.cfg', setup, manifest), { count: 2 }).ok).toBe(true);
    expect(seen).toEqual([{ count: 2 }]);
  });

  it('重复工具名被拒绝，先注册的工具保留', () => {
    const host = createPluginHost();
    host.load(
      plugin('test.a', (ctx) => {
        ctx.tools.register({ name: 'same', create: () => tool('same') });
      })
    );

    const result = host.load(
      plugin('test.b', (ctx) => {
        ctx.tools.register({ name: 'same', create: () => tool('same') });
      })
    );
    expect(result.ok).toBe(false);
    expect(Object.keys(host.resolveTools({ root: '/workspace' }))).toEqual(['same']);
  });

  it('不支持的依赖版本范围在加载时拒绝', () => {
    const host = createPluginHost();
    host.load(plugin('test.base', () => {}));
    const result = host.load(
      plugin('test.child', () => {}, { dependencies: { 'test.base': '>=0.1.0' } })
    );

    expect(result.ok).toBe(false);
    expect(result.ok ? '' : result.error.message).toContain('版本范围');
  });

  it('异步 setup 被拒绝并回滚，晚到的注册不会泄漏', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const host = createPluginHost();
    const asyncPlugin: LanePlugin = {
      manifest: {
        id: 'test.async',
        version: '0.1.0',
        apiVersion: PLUGIN_API_VERSION,
        kinds: ['tool'],
        permissions: [],
      },
      async setup(ctx) {
        ctx.tools.register({ name: 'early', create: () => tool('early') });
        await gate;
        ctx.tools.register({ name: 'late', create: () => tool('late') });
      },
    };

    expect(host.load(asyncPlugin).ok).toBe(false);
    expect(host.resolveTools({ root: '/workspace' })).toEqual({});

    release();
    await gate;
    await Promise.resolve();
    expect(host.resolveTools({ root: '/workspace' })).toEqual({});
    expect(host.snapshot().plugins[0].status).toBe('failed');
  });

  it('不同插件注册同一函数时，卸载一个不影响另一个', () => {
    const host = createPluginHost();
    const handler = vi.fn();
    host.load(plugin('test.a', (ctx) => ctx.events.on('ping', handler)));
    host.load(plugin('test.b', (ctx) => ctx.events.on('ping', handler)));

    host.emit('ping');
    expect(handler).toHaveBeenCalledTimes(2);
    host.unload('test.a');
    host.emit('ping');
    expect(handler).toHaveBeenCalledTimes(3);
  });

  it('事件监听抛错不影响 emit 和其他监听', () => {
    const host = createPluginHost();
    const good = vi.fn();
    host.load(
      plugin('test.a', (ctx) =>
        ctx.events.on('ping', () => {
          throw new Error('boom');
        })
      )
    );
    host.load(plugin('test.b', (ctx) => ctx.events.on('ping', good)));

    expect(() => host.emit('ping')).not.toThrow();
    expect(good).toHaveBeenCalledTimes(1);
  });

  it('校验失败后重试不会重复调用 dispose', () => {
    const host = createPluginHost();
    const dispose = vi.fn();
    expect(host.load(plugin('test.retry', () => {}, { apiVersion: '2' }, dispose)).ok).toBe(false);
    expect(host.load(plugin('test.retry', () => {}, {}, dispose)).ok).toBe(true);
    expect(host.unload('test.retry')).toBe(true);
    expect(dispose).toHaveBeenCalledTimes(1);
  });

  it('setup 失败只 dispose 一次，卸载失败条目不再调用', () => {
    const host = createPluginHost();
    const dispose = vi.fn();
    expect(
      host.load(
        plugin(
          'test.boom',
          () => {
            throw new Error('boom');
          },
          {},
          dispose
        )
      ).ok
    ).toBe(false);
    expect(dispose).toHaveBeenCalledTimes(1);
    expect(host.unload('test.boom')).toBe(true);
    expect(dispose).toHaveBeenCalledTimes(1);
  });

  it('诊断快照包含版本、状态和注册项', () => {
    const host = createPluginHost();
    host.load(
      plugin('test.tools', (ctx) => {
        ctx.tools.register({ name: 'demo', create: () => tool('demo') });
      })
    );

    const snapshot = host.snapshot();
    expect(snapshot.apiVersion).toBe(PLUGIN_API_VERSION);
    expect(snapshot.plugins[0]).toMatchObject({
      id: 'test.tools',
      version: '0.1.0',
      status: 'loaded',
      registrations: { tools: ['demo'] },
    });
  });
});

describe('profile 与配置分层', () => {
  const silent = { debug() {}, info() {}, warn() {}, error() {} };
  const configSchema = z.object({ value: z.string() });

  it('按 base → profile → runtime 合并插件配置，并记录 profile', async () => {
    const seen: Record<string, unknown> = {};
    const make = (id: string) =>
      plugin(
        id,
        (_ctx, config) => {
          seen[id] = config;
        },
        { configSchema }
      );

    const host = createPluginHost({ logger: silent });
    const result = await loadProfilePlugins(
      host,
      {
        id: 'test',
        plugins: [make('p.one'), make('p.two')],
        config: { 'p.one': { value: 'profile' } },
      },
      {
        config: { 'p.one': { value: 'base' }, 'p.two': { value: 'base' } },
        runtime: { 'p.one': { value: 'runtime' } },
      }
    );

    expect(result).toEqual({ profile: 'test', loaded: ['p.one', 'p.two'], failed: [] });
    expect(seen).toEqual({ 'p.one': { value: 'runtime' }, 'p.two': { value: 'base' } });
    expect(host.snapshot().profile).toBe('test');
  });

  it('单个插件的合并配置不合法时只禁用该插件', async () => {
    const host = createPluginHost({ logger: silent });
    const result = await loadProfilePlugins(
      host,
      {
        id: 'test',
        plugins: [
          plugin('p.good', () => {}, { configSchema }),
          plugin('p.bad', () => {}, { configSchema }),
        ],
      },
      { config: { 'p.good': { value: 'ok' }, 'p.bad': { value: 1 } } }
    );

    expect(result.loaded).toEqual(['p.good']);
    expect(result.failed.map((item) => item.id)).toEqual(['p.bad']);
    expect(host.snapshot().plugins.find((item) => item.id === 'p.bad')?.status).toBe('failed');
  });

  it('mergePluginConfig 逐层覆盖，未涉及的插件保持原值', () => {
    expect(
      mergePluginConfig({ a: { x: 1, y: 1 }, b: { z: 1 } }, { a: { y: 2 } }, undefined, {
        c: { w: 1 },
      })
    ).toEqual({ a: { x: 1, y: 2 }, b: { z: 1 }, c: { w: 1 } });
  });
});

describe('manifest kinds 与能力隔离', () => {
  const silent = { debug() {}, info() {}, warn() {}, error() {} };

  it('kinds 可同时声明 tool/view/domain', () => {
    const host = createPluginHost({ logger: silent });
    const loaded = host.load(
      plugin(
        'multi.cap',
        (ctx) => {
          ctx.tools.register({ name: 'multi-tool', create: () => tool('multi-tool') });
          ctx.views.register({
            kind: 'demo-card',
            version: 1,
            surface: 'card',
            propsSchema: z.any(),
          });
          ctx.policy.register({ id: 'demo-policy', requiresApproval: () => false });
          ctx.skills.register({
            id: 'demo-skill',
            list: () => [],
            save: async () => ({ ok: true, path: 'x' }),
            resolve: async () => [],
          });
        },
        { kinds: ['tool', 'view', 'domain'] }
      )
    );

    expect(loaded.ok).toBe(true);
    const snapshot = host.snapshot().plugins[0];
    expect(snapshot.kinds).toEqual(['tool', 'view', 'domain']);
    expect(host.resolveTools({ root: '/tmp' })).toHaveProperty('multi-tool');
    expect(snapshot.registrations).toMatchObject({
      tools: ['multi-tool'],
      views: ['demo-card'],
      policy: ['demo-policy'],
      skills: ['demo-skill'],
    });
    expect(snapshot.views).toEqual([{ kind: 'demo-card', version: 1, surface: 'card' }]);
  });

  it('重复 view kind/version 与非法定义会报错', () => {
    const host = createPluginHost({ logger: silent });
    const definition = {
      kind: 'dup-card',
      version: 1,
      surface: 'card' as const,
      propsSchema: z.any(),
    };
    expect(
      host.load(plugin('views.a', (ctx) => ctx.views.register(definition), { kinds: ['view'] })).ok
    ).toBe(true);
    const duplicate = host.load(
      plugin('views.b', (ctx) => ctx.views.register({ ...definition }), { kinds: ['view'] })
    );
    expect(duplicate.ok).toBe(false);
    expect(duplicate.ok ? '' : duplicate.error.message).toContain('视图重复注册');

    const invalid = host.load(
      plugin('views.invalid', (ctx) => ctx.views.register({ kind: 'bad', version: 1 } as never), {
        kinds: ['view'],
      })
    );
    expect(invalid.ok).toBe(false);
    expect(invalid.ok ? '' : invalid.error.message).toContain('surface');
  });

  it('只有 kind 的旧 manifest 会被拒绝', () => {
    const host = createPluginHost({ logger: silent });
    const legacy = {
      manifest: {
        id: 'legacy',
        version: '0.1.0',
        apiVersion: PLUGIN_API_VERSION,
        kind: 'tool',
        permissions: [],
      },
      setup() {},
    } as unknown as LanePlugin;

    expect(host.load(legacy).ok).toBe(false);
    expect(host.snapshot().plugins[0].status).toBe('failed');
    expect(host.snapshot().plugins[0].kinds).toEqual([]);
  });

  it('空 kinds 被拒绝', () => {
    const host = createPluginHost({ logger: silent });
    const result = host.load(plugin('empty.kinds', () => {}, { kinds: [] }));
    expect(result.ok).toBe(false);
    expect(host.snapshot().plugins[0].status).toBe('failed');
  });

  it('未声明的能力注册会失败，且不影响其他插件', () => {
    const host = createPluginHost({ logger: silent });
    const result = host.load(
      plugin('tool.only', (ctx) => {
        ctx.models.register({ id: 'x', supports: () => true, create: () => undefined });
      })
    );

    expect(result.ok).toBe(false);
    expect(result.ok ? '' : result.error.message).toContain('未声明 model 能力');
    expect(host.snapshot().plugins.find((item) => item.id === 'tool.only')?.status).toBe('failed');
    expect(host.load(plugin('healthy', () => {})).ok).toBe(true);
  });

  it('policy / skill-source 形状错误在加载阶段暴露', () => {
    const host = createPluginHost({ logger: silent });
    const badPolicy = host.load(
      plugin('bad.policy', (ctx) => ctx.policy.register({ id: 'broken' } as never), {
        kinds: ['policy'],
      })
    );
    expect(badPolicy.ok).toBe(false);
    expect(badPolicy.ok ? '' : badPolicy.error.message).toContain('requiresApproval');

    const badSkill = host.load(
      plugin('bad.skill', (ctx) => ctx.skills.register({ id: 'broken', list: () => [] } as never), {
        kinds: ['skill-source'],
      })
    );
    expect(badSkill.ok).toBe(false);
    expect(badSkill.ok ? '' : badSkill.error.message).toContain('save');
  });

  it('storage 能力可以注册 provider 并随卸载撤销', () => {
    const host = createPluginHost({ logger: silent });
    const provider = { id: 'demo.storage', open: async () => ({}) as never };

    expect(
      host.load(
        plugin(
          'storage.provider',
          (ctx) => {
            ctx.storage.register(provider);
          },
          { kinds: ['storage'] }
        )
      ).ok
    ).toBe(true);
    expect(host.storageProviders()).toEqual([provider]);
    expect(host.snapshot().plugins[0].registrations.storage).toEqual(['demo.storage']);

    host.unload('storage.provider');
    expect(host.storageProviders()).toEqual([]);
  });
});

describe('跨插件选择规则', () => {
  const silent = { debug() {}, info() {}, warn() {}, error() {} };

  it('模型 adapter 后加载者优先，卸载后退回前一个', () => {
    const host = createPluginHost({ logger: silent });
    host.load(
      plugin(
        'model.first',
        (ctx) =>
          ctx.models.register({
            id: 'first',
            supports: () => true,
            create: () => ({ from: 'first' }),
          }),
        { kinds: ['model'] }
      )
    );
    host.load(
      plugin(
        'model.last',
        (ctx) =>
          ctx.models.register({
            id: 'last',
            supports: () => true,
            create: () => ({ from: 'last' }),
          }),
        { kinds: ['model'] }
      )
    );

    expect(host.resolveModel({}, {})).toEqual({ from: 'last' });
    host.unload('model.last');
    expect(host.resolveModel({}, {})).toEqual({ from: 'first' });
  });

  it('resolveModel 只尝试声明 supports 的 adapter', () => {
    const host = createPluginHost({ logger: silent });
    const blocked = vi.fn(() => ({ from: 'blocked' }));
    host.load(
      plugin(
        'model.blocked',
        (ctx) => ctx.models.register({ id: 'blocked', supports: () => false, create: blocked }),
        { kinds: ['model'] }
      )
    );
    expect(host.resolveModel({ package: 'anthropic' }, {})).toBeUndefined();
    expect(host.supportsModel({ package: 'anthropic' })).toBe(false);
    expect(blocked).not.toHaveBeenCalled();

    const create = vi.fn(() => ({ from: 'plugin' }));
    host.load(
      plugin(
        'model.plugin',
        (ctx) =>
          ctx.models.register({
            id: 'plugin',
            supports: (entry) => (entry as { package?: string }).package === 'anthropic',
            create,
          }),
        { kinds: ['model'] }
      )
    );
    expect(host.resolveModel({ package: 'anthropic' }, {})).toEqual({ from: 'plugin' });
    expect(host.resolveModel({ package: 'openai-compatible' }, {})).toBeUndefined();
    expect(host.supportsModel({ package: 'anthropic' })).toBe(true);
    expect(host.supportsModel({ package: 'openai-compatible' })).toBe(false);
    expect(create).toHaveBeenCalledTimes(1);
  });

  it('同 id 策略后加载者覆盖，无匹配时退回首个', () => {
    const host = createPluginHost({ logger: silent });
    const policy = (id: string, allow: boolean) => ({
      id,
      requiresApproval: () => allow,
    });
    host.load(
      plugin('policy.first', (ctx) => ctx.policy.register(policy('permission-mode', false)), {
        kinds: ['policy'],
      })
    );
    host.load(
      plugin('policy.last', (ctx) => ctx.policy.register(policy('permission-mode', true)), {
        kinds: ['policy'],
      })
    );

    expect(
      host.policyFor('permission-mode')?.requiresApproval(tool('x'), { permissionMode: 'full' })
    ).toBe(true);
    expect(host.policyFor('missing')?.id).toBe('permission-mode');
    host.unload('policy.last');
    expect(
      host.policyFor('permission-mode')?.requiresApproval(tool('x'), { permissionMode: 'full' })
    ).toBe(false);
  });

  it('技能来源首个注册者生效', () => {
    const host = createPluginHost({ logger: silent });
    const source = (id: string): SkillSource => ({
      id,
      list: () => [],
      save: async () => ({ ok: true, path: id }),
      resolve: async () => [],
    });
    const first = source('first');
    const last = source('last');
    host.load(
      plugin('skill.first', (ctx) => ctx.skills.register(first), { kinds: ['skill-source'] })
    );
    host.load(
      plugin('skill.last', (ctx) => ctx.skills.register(last), { kinds: ['skill-source'] })
    );

    expect(host.skillSource()?.id).toBe('first');
  });

  it('loadProfile 按依赖顺序加载，声明顺序不影响', async () => {
    const host = createPluginHost({ logger: silent });
    const seen: string[] = [];
    const dependency = plugin('dep.base', () => {
      seen.push('dep');
    });
    const dependent = plugin(
      'dep.user',
      () => {
        seen.push('user');
      },
      { dependencies: { 'dep.base': '^0.1.0' } }
    );

    const result = await loadProfilePlugins(host, { id: 'test', plugins: [dependent, dependency] });

    expect(seen).toEqual(['dep', 'user']);
    expect(result.failed).toEqual([]);
  });

  it('循环依赖不会无限递归，两个插件都失败', async () => {
    const host = createPluginHost({ logger: silent });
    const a = plugin('cycle.a', () => {}, { dependencies: { 'cycle.b': '^0.1.0' } });
    const b = plugin('cycle.b', () => {}, { dependencies: { 'cycle.a': '^0.1.0' } });

    const result = await loadProfilePlugins(host, { id: 'test', plugins: [a, b] });

    expect(result.failed.map((item) => item.id).sort()).toEqual(['cycle.a', 'cycle.b']);
  });
});
