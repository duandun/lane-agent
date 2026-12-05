import { describe, expect, it } from 'vitest';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createViewRegistry, resolveView } from '@core/lib/views';
import { loadViewPlugins } from '@core/lib/viewPlugins';

function moduleSource(id: string, body: string): string {
  return `export default {
  manifest: { id: '${id}', version: '0.1.0', apiVersion: '1' },
  setup(api) {
    ${body}
  },
};`;
}

function registerSource(kind: string, surface: 'card' | 'activity' = 'card'): string {
  return `api.register({
      kind: '${kind}',
      version: 1,
      surface: '${surface}',
      propsSchema: api.zod.object({}),
      render: () => api.React.createElement('div', null, '${kind}'),
    });`;
}

async function fixture(source: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'lane-view-plugin-'));
  const file = join(dir, 'plugin.mjs');
  await writeFile(file, source);
  return pathToFileURL(file).href;
}

describe('loadViewPlugins', () => {
  it('加载插件并注册数据驱动视图', async () => {
    const url = await fixture(moduleSource('test.view', registerSource('demo-card')));
    const registry = createViewRegistry();

    const results = await loadViewPlugins([{ module: url }], { registry });

    expect(results).toEqual([{ id: 'test.view', module: url, status: 'loaded' }]);
    const definition = resolveView(registry, { kind: 'demo-card', version: 1, props: {} });
    expect(definition?.surface).toBe('card');
    expect(typeof definition?.component).toBe('function');
  });

  it('surface 原样注册', async () => {
    const url = await fixture(
      moduleSource('test.activity', registerSource('activity-card', 'activity'))
    );
    const registry = createViewRegistry();
    await loadViewPlugins([{ module: url }], { registry });

    expect(resolveView(registry, { kind: 'activity-card', version: 1, props: {} })?.surface).toBe(
      'activity'
    );
  });

  it('重复 kind/version 只影响后加载的插件', async () => {
    const first = await fixture(moduleSource('test.first', registerSource('same-card')));
    const second = await fixture(moduleSource('test.second', registerSource('same-card')));
    const registry = createViewRegistry();

    const results = await loadViewPlugins([{ module: first }, { module: second }], { registry });

    expect(results.map((item) => item.status)).toEqual(['loaded', 'failed']);
    expect(results[1].error).toContain('视图重复注册');
    expect(resolveView(registry, { kind: 'same-card', version: 1, props: {} })).toBeDefined();
  });

  it('setup 失败会回滚已注册的视图', async () => {
    const url = await fixture(
      moduleSource(
        'test.rollback',
        `${registerSource('rolled-back')}
    throw new Error('setup failed');`
      )
    );
    const registry = createViewRegistry();

    const results = await loadViewPlugins([{ module: url }], { registry });

    expect(results[0]).toMatchObject({ status: 'failed' });
    expect(results[0].error).toContain('setup failed');
    expect(registry.get('rolled-back', 1)).toBeUndefined();
  });

  it('注入宿主 zod，用于声明 propsSchema', async () => {
    const url = await fixture(
      moduleSource(
        'test.zod',
        `api.register({
      kind: 'zod-card',
      version: 1,
      surface: 'card',
      propsSchema: api.zod.object({ title: api.zod.string() }),
      render: () => null,
    });`
      )
    );
    const registry = createViewRegistry();
    await loadViewPlugins([{ module: url }], { registry });

    const definition = registry.get('zod-card', 1);
    expect(definition?.propsSchema?.safeParse({ title: 'ok' }).success).toBe(true);
    expect(definition?.propsSchema?.safeParse({ title: 1 }).success).toBe(false);
  });

  it('非法导出和 API 版本不兼容都只禁用该来源', async () => {
    const badExport = await fixture('export default 42;');
    const badVersion = await fixture(
      `export default {
  manifest: { id: 'test.old', version: '0.1.0', apiVersion: '2' },
  setup() {},
};`
    );
    const good = await fixture(moduleSource('test.good', registerSource('good-card')));
    const registry = createViewRegistry();

    const results = await loadViewPlugins(
      [{ module: badExport }, { module: badVersion }, { module: good }],
      { registry }
    );

    expect(results.map((item) => item.status)).toEqual(['failed', 'failed', 'loaded']);
    expect(results[0].error).toContain('不是 ViewPlugin');
    expect(results[1].error).toContain('API 版本不兼容');
    expect(registry.get('good-card', 1)).toBeDefined();
  });
});
