import { describe, expect, it } from 'vitest';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createPluginHost, loadProfilePlugins } from '@lane/lane-plugin';
import { VIEW_KINDS } from '@lane/lane-views';
import {
  createFileToolsPlugin,
  createLocalSkillPlugin,
  createOpenAICompatibleModelPlugin,
  createPermissionPolicyPlugin,
  createQuestionToolPlugin,
  createSearchToolsPlugin,
  createShellToolsPlugin,
  createWebSearchToolsPlugin,
} from '../src/plugins/builtinPlugins';
import { builtinProfile } from '../src/plugins/profiles';

describe('内置工具插件', () => {
  it('注册文件/搜索工具，卸载一个插件不影响另一个', async () => {
    const root = await mkdtemp(join(tmpdir(), 'lane-plugins-'));
    const host = createPluginHost();
    expect(host.load(createFileToolsPlugin()).ok).toBe(true);
    expect(host.load(createSearchToolsPlugin()).ok).toBe(true);

    const tools = host.resolveTools({ root });
    expect(Object.keys(tools).sort()).toEqual(['edit', 'glob', 'grep', 'read', 'write']);
    expect(tools.write.requiresPermission).toBe(true);
    expect(tools.edit.requiresPermission).toBe(true);
    expect(tools.read.requiresPermission).toBe(false);
    expect(tools.grep.requiresPermission).toBe(false);
    expect(tools.glob.requiresPermission).toBe(false);
    expect(host.snapshot().plugins.find((item) => item.id === 'lane.tool.fs')?.kinds).toEqual([
      'tool',
      'view',
    ]);

    host.unload('lane.tool.fs');
    expect(Object.keys(host.resolveTools({ root })).sort()).toEqual(['glob', 'grep']);
    host.unload('lane.tool.search');
    expect(host.resolveTools({ root })).toEqual({});
  });

  it('shell 插件注册 bash，需要审批，卸载后消失', async () => {
    const root = await mkdtemp(join(tmpdir(), 'lane-shell-'));
    const host = createPluginHost();
    expect(host.load(createShellToolsPlugin()).ok).toBe(true);

    const tools = host.resolveTools({ root });
    expect(Object.keys(tools)).toEqual(['bash']);
    expect(tools.bash.requiresPermission).toBe(true);

    host.unload('lane.tool.shell');
    expect(host.resolveTools({ root })).toEqual({});
  });

  it('web 插件注册 web_search，卸载后消失', async () => {
    const root = await mkdtemp(join(tmpdir(), 'lane-web-'));
    const host = createPluginHost();
    expect(host.load(createWebSearchToolsPlugin()).ok).toBe(true);

    const tools = host.resolveTools({ root, webSearchKey: 'exa-key' });
    expect(Object.keys(tools)).toEqual(['web_search']);
    expect(tools.web_search.requiresPermission).toBe(false);

    host.unload('lane.tool.web');
    expect(host.resolveTools({ root })).toEqual({});
  });

  it('question 插件只在有 askForm 时解析出工具', async () => {
    const root = await mkdtemp(join(tmpdir(), 'lane-question-'));
    const host = createPluginHost();
    expect(host.load(createQuestionToolPlugin()).ok).toBe(true);

    expect(host.resolveTools({ root })).toEqual({});

    const tools = host.resolveTools({
      root,
      sessionID: 's1',
      askForm: () => new Promise(() => {}),
    });
    expect(Object.keys(tools)).toEqual(['question']);
    expect(tools.question.requiresPermission).toBe(false);

    host.unload('lane.tool.question');
    expect(host.resolveTools({ root, sessionID: 's1' })).toEqual({});
  });

  it('model 插件注册 OpenAI 兼容适配器，卸载后消失', () => {
    const host = createPluginHost();
    expect(host.load(createOpenAICompatibleModelPlugin()).ok).toBe(true);

    const adapters = host.models();
    expect(adapters.map((adapter) => adapter.id)).toEqual(['openai-compatible']);
    expect(
      adapters[0].supports({
        package: 'openai-compatible',
        baseURL: 'http://x',
        apiKey: 'k',
      } as never)
    ).toBe(true);
    expect(
      adapters[0].supports({
        package: 'anthropic',
        baseURL: 'http://x',
        apiKey: 'k',
      } as never)
    ).toBe(false);
    expect(
      adapters[0].supports({ package: 'openai-compatible', baseURL: 'http://x' } as never)
    ).toBe(false);

    host.unload('lane.model.openai-compatible');
    expect(host.models()).toEqual([]);
  });
});

describe('内置策略与技能来源插件', () => {
  it('权限策略插件实现三档审批，卸载后消失', () => {
    const host = createPluginHost();
    expect(host.load(createPermissionPolicyPlugin()).ok).toBe(true);
    const [policy] = host.policies() as Array<{
      id: string;
      requiresApproval(
        tool: { name: string; requiresPermission: boolean },
        context: { permissionMode: 'read-only' | 'workspace' | 'full' }
      ): boolean;
    }>;
    const tool = (name: string, requiresPermission = true) => ({ name, requiresPermission });

    expect(policy.id).toBe('permission-mode');
    expect(policy.requiresApproval(tool('read', false), { permissionMode: 'read-only' })).toBe(
      false
    );
    expect(policy.requiresApproval(tool('write'), { permissionMode: 'read-only' })).toBe(true);
    expect(policy.requiresApproval(tool('write'), { permissionMode: 'workspace' })).toBe(false);
    expect(policy.requiresApproval(tool('bash'), { permissionMode: 'workspace' })).toBe(true);
    expect(policy.requiresApproval(tool('bash'), { permissionMode: 'full' })).toBe(false);

    host.unload('lane.policy.permission-mode');
    expect(host.policies()).toEqual([]);
  });

  it('本地技能来源插件注册与卸载', () => {
    const host = createPluginHost();
    expect(host.load(createLocalSkillPlugin()).ok).toBe(true);
    const [source] = host.skills() as Array<{
      id: string;
      list(root?: string): unknown;
      resolve(ids: string[], root?: string): unknown;
    }>;
    expect(source.id).toBe('local');
    expect(typeof source.list).toBe('function');
    expect(typeof source.resolve).toBe('function');

    host.unload('lane.skill.local');
    expect(host.skills()).toEqual([]);
  });
});

describe('内置 profile 的视图定义', () => {
  it('与 lane-protocol 的 VIEW_KINDS 一致', async () => {
    const host = createPluginHost();
    const result = await loadProfilePlugins(host, builtinProfile('desktop-local'));
    expect(result.failed).toEqual([]);

    const views = new Map(host.views().map((view) => [view.kind, view]));
    for (const [kind, definition] of Object.entries(VIEW_KINDS)) {
      const registered = views.get(kind);
      expect(registered).toMatchObject({
        kind,
        version: definition.version,
        surface: definition.surface,
      });
      expect(registered?.propsSchema).toBe(definition.propsSchema);
    }
  });
});
