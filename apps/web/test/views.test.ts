import { describe, expect, it } from 'vitest';
import type { ViewDescriptor } from '@lane/lane-protocol';
import {
  createViewRegistry,
  liveViews,
  readPersistedViews,
  resolveView,
  viewsForTool,
} from '@core/lib/views';

const fileDiff = (version = 1): ViewDescriptor => ({
  kind: 'file-diff',
  version,
  props: { path: 'a.txt', oldText: '', newText: 'a' },
});

const component = () => null;

describe('view registry', () => {
  it('按 kind 和 version 解析组件，未知 kind / 版本不兼容返回 undefined', () => {
    const registry = createViewRegistry([{ kind: 'file-diff', version: 1, component }]);
    expect(resolveView(registry, fileDiff())?.component).toBe(component);
    expect(resolveView(registry, { ...fileDiff(), kind: 'unknown' })).toBeUndefined();
    expect(resolveView(registry, fileDiff(2))).toBeUndefined();
  });

  it('register 返回的 disposer 撤销后不再解析', () => {
    const registry = createViewRegistry();
    const dispose = registry.register({ kind: 'file-diff', version: 1, component });
    expect(resolveView(registry, fileDiff())?.component).toBe(component);
    dispose();
    expect(resolveView(registry, fileDiff())).toBeUndefined();
  });
});

describe('view descriptors on messages', () => {
  it('读取 toolMetadata.laneViews，非法或为空时视为没有', () => {
    expect(readPersistedViews({ laneViews: [fileDiff()] })).toEqual([fileDiff()]);
    expect(readPersistedViews({ laneViews: [{ kind: 'file-diff' }] })).toBeUndefined();
    expect(readPersistedViews({ laneViews: [] })).toBeUndefined();
    expect(readPersistedViews(undefined)).toBeUndefined();
  });

  it('优先现场生成描述符，空列表时回退到持久化描述符', () => {
    const persisted = [fileDiff()];
    expect(viewsForTool({ name: 'read', views: persisted })).toEqual(persisted);
    expect(viewsForTool({ name: 'write', input: { path: 'b.txt', content: 'b' } })).toEqual([
      { kind: 'file-diff', version: 1, props: { path: 'b.txt', oldText: '', newText: 'b' } },
    ]);
    expect(viewsForTool({ name: 'read', input: { path: 'b.txt' } })).toEqual([]);
  });

  it('bash 现场生成终端视图，带输出时保留退出码与 stderr', () => {
    expect(viewsForTool({ name: 'bash', input: { command: 'echo hi' } })).toEqual([
      { kind: 'terminal', version: 1, props: { command: 'echo hi' } },
    ]);
    expect(
      viewsForTool({
        name: 'bash',
        input: { command: 'false' },
        output: { code: 1, stdout: '', stderr: 'err\n' },
      })
    ).toEqual([
      {
        kind: 'terminal',
        version: 1,
        props: { command: 'false', stdout: '', stderr: 'err\n', code: 1 },
      },
    ]);
  });

  it('grep/glob 现场生成搜索视图，按模式带总数', () => {
    expect(
      viewsForTool({
        name: 'grep',
        input: { pattern: 'beta' },
        output: { matches: [{ path: 'a.ts', line: 2, text: 'beta' }] },
      })
    ).toEqual([
      {
        kind: 'search',
        version: 1,
        props: {
          mode: 'grep',
          pattern: 'beta',
          matches: [{ path: 'a.ts', line: 2, text: 'beta' }],
          total: 1,
        },
      },
    ]);
    expect(
      viewsForTool({ name: 'glob', input: { pattern: '*.ts' }, output: { files: ['a.ts'] } })
    ).toEqual([
      {
        kind: 'search',
        version: 1,
        props: { mode: 'glob', pattern: '*.ts', files: ['a.ts'], total: 1 },
      },
    ]);
  });

  it('web_search 现场生成 Web 视图，空结果保留可读状态', () => {
    expect(
      viewsForTool({
        name: 'web_search',
        input: { query: 'lane' },
        output: { results: [{ title: 'Lane', url: 'https://lane.dev', snippet: '摘要' }] },
      })
    ).toEqual([
      {
        kind: 'web',
        version: 1,
        props: {
          query: 'lane',
          sources: [{ title: 'Lane', url: 'https://lane.dev', snippet: '摘要' }],
        },
      },
    ]);
    expect(
      viewsForTool({ name: 'web_search', input: { query: 'lane' }, output: { results: [] } })
    ).toEqual([{ kind: 'web', version: 1, props: { query: 'lane', sources: [] } }]);
  });

  it('liveViews 对非文件/终端/搜索/Web 工具返回空列表', () => {
    expect(liveViews('read', { path: 'b.txt' })).toEqual([]);
  });
});
