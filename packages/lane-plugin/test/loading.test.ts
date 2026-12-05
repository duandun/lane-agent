import { describe, expect, it } from 'vitest';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import { createPluginHost, loadPlugins, type LanePlugin } from '../src/index';

const silent = { debug() {}, info() {}, warn() {}, error() {} };

function fixture(id: string, name: string, renderer?: string): string {
  const rendererLine = renderer ? `\n    renderer: '${renderer}',` : '';
  return `export default {
  manifest: {
    id: '${id}',
    version: '0.1.0',
    apiVersion: '1',
    kinds: ['tool'],${rendererLine}
    permissions: [],
  },
  setup(ctx, config) {
    ctx.tools.register({
      name: '${name}',
      create: () => ({
        name: '${name}',
        description: 'cfg:' + JSON.stringify(config ?? null),
        schema: {},
        requiresPermission: false,
        execute: async () => ({ ok: true }),
      }),
    });
  },
};`;
}

describe('loadPlugins', () => {
  it('加载本地模块并按 base → profile → runtime 合并配置', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'lane-loading-'));
    const file = join(dir, 'plugin.mjs');
    await writeFile(file, fixture('fixture.tool', 'fixture_tool'));

    const host = createPluginHost({ logger: silent });
    const results = await loadPlugins(host, [{ type: 'module', module: file }], {
      config: { 'fixture.tool': { value: 'base', keep: 1 } },
      profileConfig: { 'fixture.tool': { value: 'profile' } },
      runtime: { 'fixture.tool': { stamp: 2 } },
    });

    expect(results).toEqual([{ id: 'fixture.tool', module: file, status: 'loaded' }]);
    const tool = host.resolveTools({ root: dir }).fixture_tool;
    expect(tool?.description).toBe('cfg:{"value":"profile","keep":1,"stamp":2}');
  });

  it('相对模块路径按 baseDir 解析', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'lane-loading-'));
    await writeFile(join(dir, 'relative.mjs'), fixture('fixture.relative', 'relative_tool'));

    const host = createPluginHost({ logger: silent });
    const results = await loadPlugins(host, [{ type: 'module', module: './relative.mjs' }], {
      baseDir: dir,
    });

    expect(results[0]).toMatchObject({ id: 'fixture.relative', status: 'loaded' });
  });

  it('manifest.renderer 按插件模块所在目录解析', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'lane-loading-'));
    const file = join(dir, 'plugin.mjs');
    await writeFile(file, fixture('fixture.renderer', 'renderer_tool', './renderer.mjs'));
    await writeFile(join(dir, 'renderer.mjs'), 'export default { setup() {} };');

    const host = createPluginHost({ logger: silent });
    const results = await loadPlugins(host, [{ type: 'module', module: file }]);

    expect(results[0]).toMatchObject({
      id: 'fixture.renderer',
      status: 'loaded',
      renderer: join(dir, 'renderer.mjs'),
    });
  });

  it('实例来源按 dependencies 排序加载，结果保持输入顺序', async () => {
    const seen: string[] = [];
    const dependency: LanePlugin = {
      manifest: {
        id: 'fixture.dep',
        version: '0.1.0',
        apiVersion: '1',
        kinds: ['tool'],
        permissions: [],
      },
      setup() {
        seen.push('dep');
      },
    };
    const dependent: LanePlugin = {
      manifest: {
        id: 'fixture.user',
        version: '0.1.0',
        apiVersion: '1',
        kinds: ['tool'],
        permissions: [],
        dependencies: { 'fixture.dep': '^0.1.0' },
      },
      setup() {
        seen.push('user');
      },
    };
    const host = createPluginHost({ logger: silent });

    const results = await loadPlugins(host, [
      { type: 'instance', plugin: dependent },
      { type: 'instance', plugin: dependency },
    ]);

    expect(seen).toEqual(['dep', 'user']);
    expect(results.map((item) => item.id)).toEqual(['fixture.user', 'fixture.dep']);
    expect(results.map((item) => item.status)).toEqual(['loaded', 'loaded']);
  });

  it('模块失败只影响该来源，后续来源继续加载', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'lane-loading-'));
    const bad = join(dir, 'bad.mjs');
    await writeFile(bad, 'export default {};');
    const good = join(dir, 'good.mjs');
    await writeFile(good, fixture('fixture.good', 'good_tool'));

    const host = createPluginHost({ logger: silent });
    const results = await loadPlugins(host, [
      { type: 'module', module: bad },
      { type: 'module', module: join(dir, 'missing.mjs') },
      { type: 'module', module: good },
    ]);

    expect(results.map((item) => item.status)).toEqual(['failed', 'failed', 'loaded']);
    expect(results[0].error).toContain('不是 LanePlugin');
    expect(results[1].module).toContain('missing.mjs');
    expect(host.resolveTools({ root: dir })).toHaveProperty('good_tool');
  });

  it('实例来源走同一入口', async () => {
    const instance: LanePlugin = {
      manifest: {
        id: 'fixture.instance',
        version: '0.1.0',
        apiVersion: '1',
        kinds: ['tool'],
        permissions: [],
      },
      setup(ctx) {
        ctx.tools.register({
          name: 'instance_tool',
          create: () => ({
            name: 'instance_tool',
            description: 'instance',
            schema: z.object({}),
            requiresPermission: false,
            execute: async () => ({}),
          }),
        });
      },
    };
    const host = createPluginHost({ logger: silent });

    const results = await loadPlugins(host, [{ type: 'instance', plugin: instance }]);

    expect(results).toEqual([{ id: 'fixture.instance', module: '<instance>', status: 'loaded' }]);
    expect(host.resolveTools({ root: '/tmp' })).toHaveProperty('instance_tool');
  });

  it('模块 manifest 不合法时记录失败', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'lane-loading-'));
    const file = join(dir, 'invalid.mjs');
    await writeFile(
      file,
      `export default {
  manifest: { id: 'fixture.invalid', version: '0.1.0', apiVersion: '1', kinds: [] },
  setup() {},
};`
    );

    const host = createPluginHost({ logger: silent });
    const results = await loadPlugins(host, [{ type: 'module', module: file }]);

    expect(results[0]).toMatchObject({ id: 'fixture.invalid', status: 'failed' });
    expect(host.snapshot().plugins[0].status).toBe('failed');
  });
});
