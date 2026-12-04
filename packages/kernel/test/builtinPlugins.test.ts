import { describe, expect, it } from 'vitest';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createPluginHost } from '@lane/lane-plugin';
import {
  createFileToolsPlugin,
  createOpenAICompatibleModelPlugin,
  createQuestionToolPlugin,
  createSearchToolsPlugin,
  createShellToolsPlugin,
  createWebSearchToolsPlugin,
} from '../src/builtinPlugins';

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
    expect(adapters[0].supports({} as never)).toBe(true);

    host.unload('lane.model.openai-compatible');
    expect(host.models()).toEqual([]);
  });
});
