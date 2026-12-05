import { describe, expect, it } from 'vitest';
import { VIEW_KINDS } from '@lane/lane-views';
import type { ViewDescriptor } from '@lane/lane-protocol';
import { viewRegistry } from '@core/components/ViewRenderer';
import {
  activityViewsOf,
  cardViewsOf,
  createViewRegistry,
  liveViews,
  readPersistedViews,
  resolveView,
  viewPreview,
  viewPropsValid,
  viewsForTool,
} from '@core/lib/views';

const fileDiff = (version = 1): ViewDescriptor => ({
  kind: 'file-diff',
  version,
  props: { path: 'a.txt', oldText: '', newText: 'a' },
});

const component = () => null;
const classificationRegistry = createViewRegistry([
  { kind: 'file-diff', version: 1, surface: 'card', component },
  { kind: 'terminal', version: 1, surface: 'activity', component },
  { kind: 'search', version: 1, surface: 'activity', component },
  { kind: 'web', version: 1, surface: 'activity', component },
]);

describe('view registry', () => {
  it('内置注册表与 VIEW_KINDS 的元数据一致', () => {
    for (const [kind, definition] of Object.entries(VIEW_KINDS)) {
      const registered = viewRegistry.get(kind, definition.version);
      expect(registered).toMatchObject({
        kind,
        version: definition.version,
        surface: definition.surface,
      });
      expect(registered?.propsSchema).toBe(definition.propsSchema);
    }
  });

  it('按 kind 和 version 解析组件，未知 kind / 版本不兼容返回 undefined', () => {
    const registry = createViewRegistry([
      { kind: 'file-diff', version: 1, surface: 'card', component },
    ]);
    expect(resolveView(registry, fileDiff())?.component).toBe(component);
    expect(resolveView(registry, { ...fileDiff(), kind: 'unknown' })).toBeUndefined();
    expect(resolveView(registry, fileDiff(2))).toBeUndefined();
  });

  it('register 返回的 disposer 撤销后不再解析', () => {
    const registry = createViewRegistry();
    const dispose = registry.register({
      kind: 'file-diff',
      version: 1,
      surface: 'card',
      component,
    });
    expect(resolveView(registry, fileDiff())?.component).toBe(component);
    dispose();
    expect(resolveView(registry, fileDiff())).toBeUndefined();
  });

  it('props schema 校验失败时视为不可渲染', () => {
    const definition = {
      kind: 'demo',
      version: 1,
      surface: 'card' as const,
      propsSchema: { safeParse: (value: unknown) => ({ success: (value as any).ok === true }) },
      component,
    };
    expect(viewPropsValid(definition, { kind: 'demo', version: 1, props: { ok: true } })).toBe(
      true
    );
    expect(viewPropsValid(definition, { kind: 'demo', version: 1, props: { ok: false } })).toBe(
      false
    );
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

  it('终端/搜索/Web 归入活动组，文件 diff 和未知视图单独成卡片', () => {
    const bash = {
      name: 'bash',
      input: { command: 'echo hi' },
      output: { code: 0, stdout: 'hi\n', stderr: '' },
    };
    expect(cardViewsOf(bash, classificationRegistry)).toEqual([]);
    expect(activityViewsOf(bash, classificationRegistry).map((view) => view.kind)).toEqual([
      'terminal',
    ]);
    expect(viewPreview(activityViewsOf(bash, classificationRegistry)[0]!)).toBe('echo hi');

    const write = { name: 'write', input: { path: 'a.txt', content: 'a' } };
    expect(cardViewsOf(write, classificationRegistry).map((view) => view.kind)).toEqual([
      'file-diff',
    ]);
    expect(activityViewsOf(write, classificationRegistry)).toEqual([]);

    const grep = {
      name: 'grep',
      input: { pattern: 'beta' },
      output: { matches: [{ path: 'a.ts', line: 1, text: 'beta' }] },
    };
    expect(activityViewsOf(grep, classificationRegistry).map((view) => view.kind)).toEqual([
      'search',
    ]);
    expect(viewPreview(activityViewsOf(grep, classificationRegistry)[0]!)).toBe('beta');

    const web = { name: 'web_search', input: { query: 'lane' }, output: { results: [] } };
    expect(cardViewsOf(web, classificationRegistry)).toEqual([]);
    expect(viewPreview(activityViewsOf(web, classificationRegistry)[0]!)).toBe('lane');

    const custom = {
      name: 'custom',
      views: [{ kind: 'credit-card', version: 1, props: { amount: 1 } }],
    };
    expect(cardViewsOf(custom, classificationRegistry).map((view) => view.kind)).toEqual([
      'credit-card',
    ]);
    expect(activityViewsOf(custom, classificationRegistry)).toEqual([]);
  });
});
