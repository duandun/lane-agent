import { describe, expect, it } from 'vitest';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadLaneConfig, readInstructions } from '../src/config';

async function setup() {
  const base = await mkdtemp(join(tmpdir(), 'lane-config-'));
  const globalDir = join(base, 'global');
  const location = join(base, 'project');
  await mkdir(globalDir, { recursive: true });
  await mkdir(join(location, '.lane'), { recursive: true });
  return { base, globalDir, location, globalPath: join(globalDir, 'lane.json') };
}

describe('loadLaneConfig', () => {
  it('合并全局与项目配置，project 覆盖标量、深层合并模型', async () => {
    const { globalDir, location, globalPath } = await setup();
    await writeFile(
      globalPath,
      JSON.stringify({
        providers: {
          p: {
            package: 'openai-compatible',
            models: { m1: { name: '一' }, m2: { name: '旧二' } },
          },
        },
        agents: { a1: { system: '旧角色' }, a2: { system: '全局二' } },
        instructions: ['global.md'],
        model: 'p/global',
      })
    );
    await writeFile(
      join(location, '.lane', 'lane.json'),
      JSON.stringify({
        providers: { p: { models: { m2: { name: '新二' }, m3: { name: '三' } } } },
        agents: { a1: { system: '新角色' } },
        instructions: ['project.md'],
        model: 'p/project',
        default_agent: 'a1',
        exaApiKey: 'exa-key',
      })
    );

    const loaded = loadLaneConfig({ globalPath, location });
    expect(loaded.config.model).toBe('p/project');
    expect(loaded.config.default_agent).toBe('a1');
    expect(loaded.config.exaApiKey).toBe('exa-key');
    expect(Object.keys(loaded.config.providers?.p.models ?? {})).toEqual(['m1', 'm2', 'm3']);
    expect(loaded.config.providers?.p.models?.m2.name).toBe('新二');
    expect(loaded.config.agents?.a1.system).toBe('新角色');
    expect(loaded.config.agents?.a2.system).toBe('全局二');
    expect(loaded.instructionPaths).toEqual([
      join(globalDir, 'global.md'),
      join(location, '.lane', 'project.md'),
    ]);
  });

  it('插件条目按 module 去重，配置按全局 → 项目逐层覆盖', async () => {
    const { globalDir, location, globalPath } = await setup();
    await writeFile(
      globalPath,
      JSON.stringify({
        plugins: {
          entries: [{ module: './global-plugin.mjs' }, { module: 'demo-package' }],
          config: { 'p.one': { value: 'global', keep: 1 }, 'p.two': { value: 'g' } },
        },
      })
    );
    await writeFile(
      join(location, '.lane', 'lane.json'),
      JSON.stringify({
        plugins: {
          entries: [{ module: './project-plugin.mjs' }, { module: 'demo-package' }],
          config: { 'p.one': { value: 'project' } },
        },
      })
    );

    const loaded = loadLaneConfig({ globalPath, location });
    expect(loaded.config.plugins?.config).toEqual({
      'p.one': { value: 'project', keep: 1 },
      'p.two': { value: 'g' },
    });
    expect(loaded.config.plugins?.entries).toEqual([
      { module: join(globalDir, 'global-plugin.mjs') },
      { module: 'demo-package' },
      { module: join(location, '.lane', 'project-plugin.mjs') },
    ]);
  });

  it('同一模块的相对与绝对路径在合并后去重', async () => {
    const { globalDir, location, globalPath } = await setup();
    const shared = join(globalDir, 'shared-plugin.mjs');
    await writeFile(
      globalPath,
      JSON.stringify({ plugins: { entries: [{ module: './shared-plugin.mjs' }] } })
    );
    await writeFile(
      join(location, '.lane', 'lane.json'),
      JSON.stringify({ plugins: { entries: [{ module: shared }] } })
    );

    const loaded = loadLaneConfig({ globalPath, location });
    expect(loaded.config.plugins?.entries).toEqual([{ module: shared }]);
  });

  it('非法 JSON 层被忽略，另一层仍生效', async () => {
    const { location, globalPath } = await setup();
    await writeFile(globalPath, '{ not json');
    await writeFile(join(location, '.lane', 'lane.json'), JSON.stringify({ model: 'p/project' }));
    expect(loadLaneConfig({ globalPath, location }).config.model).toBe('p/project');
  });

  it('readInstructions 跳过不存在的文件并按顺序返回内容', async () => {
    const { base } = await setup();
    const one = join(base, 'one.md');
    await writeFile(one, '一');
    expect(await readInstructions([one, join(base, 'missing.md')])).toEqual(['一']);
  });
});
