import { describe, expect, it } from 'vitest';
import {
  approvalView,
  fileDiffView,
  questionView,
  searchView,
  terminalView,
  VIEW_KINDS,
  viewDefinition,
  ViewDescriptorSchema,
  viewsOfTool,
  webSearchView,
} from '@lane/lane-protocol';

describe('ViewDescriptorSchema', () => {
  it('接受 kind/version/props/actions', () => {
    const view = {
      kind: 'file-diff',
      version: 1,
      props: { path: 'a.txt', oldText: '', newText: 'a' },
      actions: [{ id: 'open', label: '打开' }],
    };
    expect(ViewDescriptorSchema.safeParse(view).success).toBe(true);
  });

  it('拒绝缺少 kind/version/props 或版本非正数', () => {
    expect(ViewDescriptorSchema.safeParse({ version: 1, props: {} }).success).toBe(false);
    expect(ViewDescriptorSchema.safeParse({ kind: 'file-diff', props: {} }).success).toBe(false);
    expect(ViewDescriptorSchema.safeParse({ kind: 'file-diff', version: 1 }).success).toBe(false);
    expect(
      ViewDescriptorSchema.safeParse({ kind: 'file-diff', version: 0, props: {} }).success
    ).toBe(false);
  });
});

describe('fileDiffView presenter', () => {
  it('write 生成整文件新增，edit 生成替换前后的文本', () => {
    expect(fileDiffView('write', { path: 'a.txt', content: 'a' })).toEqual({
      kind: 'file-diff',
      version: 1,
      props: { path: 'a.txt', oldText: '', newText: 'a' },
    });
    expect(fileDiffView('edit', { path: 'a.txt', oldString: 'a', newString: 'b' })).toEqual({
      kind: 'file-diff',
      version: 1,
      props: { path: 'a.txt', oldText: 'a', newText: 'b' },
    });
  });

  it('没有内容、没有改动或非 write/edit 时返回 null', () => {
    expect(fileDiffView('write', { path: 'a.txt', content: '' })).toBeNull();
    expect(fileDiffView('edit', { path: 'a.txt', oldString: 'a', newString: 'a' })).toBeNull();
    expect(fileDiffView('read', { path: 'a.txt' })).toBeNull();
    expect(fileDiffView('write', null)).toBeNull();
  });
});

describe('terminalView presenter', () => {
  it('命令、stdout/stderr 和退出码原样进入 props', () => {
    expect(
      terminalView('bash', { command: 'echo hi' }, { code: 1, stdout: 'hi\n', stderr: 'err' })
    ).toEqual({
      kind: 'terminal',
      version: 1,
      props: { command: 'echo hi', stdout: 'hi\n', stderr: 'err', code: 1 },
    });
  });

  it('运行中没有输出时只带命令；非 bash 或缺命令返回 null', () => {
    expect(terminalView('bash', { command: 'ls' }, undefined)).toEqual({
      kind: 'terminal',
      version: 1,
      props: { command: 'ls' },
    });
    expect(terminalView('write', { command: 'ls' }, undefined)).toBeNull();
    expect(terminalView('bash', {}, undefined)).toBeNull();
  });
});

describe('searchView presenter', () => {
  it('grep 保留路径/行号/文本并给出总数', () => {
    expect(
      searchView(
        'grep',
        { pattern: 'beta' },
        {
          matches: [
            { path: 'a.ts', line: 2, text: 'beta' },
            { path: 'a.ts', line: 5, text: 'beta2' },
            { path: 'b.ts', line: 1, text: 'beta' },
          ],
        }
      )
    ).toEqual({
      kind: 'search',
      version: 1,
      props: {
        mode: 'grep',
        pattern: 'beta',
        matches: [
          { path: 'a.ts', line: 2, text: 'beta' },
          { path: 'a.ts', line: 5, text: 'beta2' },
          { path: 'b.ts', line: 1, text: 'beta' },
        ],
        total: 3,
      },
    });
  });

  it('glob 给出路径列表和文件数；空结果也生成视图', () => {
    expect(searchView('glob', { pattern: '*.ts' }, { files: ['a.ts', 'b.ts'] })).toEqual({
      kind: 'search',
      version: 1,
      props: { mode: 'glob', pattern: '*.ts', files: ['a.ts', 'b.ts'], total: 2 },
    });
    expect(searchView('glob', { pattern: '*.md' }, { files: [] })).toMatchObject({
      props: { files: [], total: 0 },
    });
  });

  it('运行中没有输出、输出不合法或非 grep/glob 时返回 null', () => {
    expect(searchView('grep', { pattern: 'x' }, undefined)).toBeNull();
    expect(searchView('grep', { pattern: '' }, { matches: [] })).toBeNull();
    expect(searchView('grep', { pattern: 'x' }, { files: [] })).toBeNull();
    expect(searchView('read', { pattern: 'x' }, { matches: [] })).toBeNull();
  });
});

describe('webSearchView presenter', () => {
  it('结构化来源进入 props，空结果也生成视图', () => {
    expect(
      webSearchView(
        'web_search',
        { query: 'lane' },
        { query: 'lane', results: [{ title: 'Lane', url: 'https://lane.dev', snippet: '摘要' }] }
      )
    ).toEqual({
      kind: 'web',
      version: 1,
      props: {
        query: 'lane',
        sources: [{ title: 'Lane', url: 'https://lane.dev', snippet: '摘要' }],
      },
    });
    expect(webSearchView('web_search', { query: 'lane' }, { query: 'lane', results: [] })).toEqual({
      kind: 'web',
      version: 1,
      props: { query: 'lane', sources: [] },
    });
  });

  it('只有原始文本时保留 text，缺字段的来源按默认值补齐', () => {
    expect(
      webSearchView('web_search', { query: 'q' }, { results: [{}], text: '原始结果' })
    ).toEqual({
      kind: 'web',
      version: 1,
      props: {
        query: 'q',
        sources: [{ title: '(无标题)', url: '', snippet: '' }],
        text: '原始结果',
      },
    });
  });

  it('非 web_search、缺 query 或没有输出时返回 null', () => {
    expect(webSearchView('read', { query: 'q' }, { results: [] })).toBeNull();
    expect(webSearchView('web_search', {}, { results: [] })).toBeNull();
    expect(webSearchView('web_search', { query: 'q' }, undefined)).toBeNull();
  });
});

describe('questionView presenter', () => {
  it('单选/多选、选项和自定义答案映射成表单字段', () => {
    expect(
      questionView('question', {
        questions: [
          {
            question: '选哪个？',
            header: '方案',
            options: [{ label: 'A', description: '甲' }, { label: 'B' }],
          },
          { question: '补充说明', multiple: true, options: [{ label: 'X' }] },
        ],
      })
    ).toEqual({
      kind: 'question',
      version: 1,
      props: {
        title: '问题',
        fields: [
          {
            key: 'q0',
            title: '方案',
            description: '选哪个？',
            type: 'string',
            options: [
              { value: 'A', label: 'A', description: '甲' },
              { value: 'B', label: 'B' },
            ],
            custom: true,
          },
          {
            key: 'q1',
            description: '补充说明',
            type: 'multiselect',
            options: [{ value: 'X', label: 'X' }],
            custom: true,
          },
        ],
      },
    });
  });

  it('非 question、空问题或非法输入返回 null', () => {
    expect(questionView('read', { questions: [{ question: 'x' }] })).toBeNull();
    expect(questionView('question', { questions: [] })).toBeNull();
    expect(questionView('question', { questions: [{}] })).toBeNull();
    expect(questionView('question', null)).toBeNull();
  });
});

describe('approvalView presenter', () => {
  it('工具名与参数进入 props，缺参数时用空对象', () => {
    expect(approvalView('bash', { command: 'rm -rf x' })).toEqual({
      kind: 'approval',
      version: 1,
      props: { toolName: 'bash', input: { command: 'rm -rf x' } },
    });
    expect(approvalView('write', undefined)).toEqual({
      kind: 'approval',
      version: 1,
      props: { toolName: 'write', input: {} },
    });
  });

  it('没有工具名时返回 null', () => {
    expect(approvalView('', {})).toBeNull();
  });
});

describe('VIEW_KINDS 单一表', () => {
  it('六个内置 kind 的元数据唯一', () => {
    expect(Object.keys(VIEW_KINDS).sort()).toEqual([
      'approval',
      'file-diff',
      'question',
      'search',
      'terminal',
      'web',
    ]);
    expect(viewDefinition('file-diff')).toMatchObject({
      kind: 'file-diff',
      version: 1,
      surface: 'card',
    });
    expect(viewDefinition('terminal').surface).toBe('activity');
    expect(viewDefinition('file-diff').propsSchema).toBe(VIEW_KINDS['file-diff'].propsSchema);
  });

  it('viewsOfTool 按表顺序产出一个描述符', () => {
    expect(viewsOfTool('write', { path: 'a.txt', content: 'x' })[0]).toMatchObject({
      kind: 'file-diff',
      version: 1,
    });
    expect(viewsOfTool('bash', { command: 'ls' }, { stdout: 'x' })[0].kind).toBe('terminal');
    expect(viewsOfTool('grep', { pattern: 'x' }, { matches: [] })[0].kind).toBe('search');
    expect(viewsOfTool('web_search', { query: 'x' }, { results: [] })[0].kind).toBe('web');
    expect(viewsOfTool('question', { questions: [{ question: 'x' }] })[0].kind).toBe('question');
    expect(viewsOfTool('read', { path: 'a.txt' })).toEqual([]);
  });

  it('liveOnly 跳过 question 和 approval', () => {
    expect(
      viewsOfTool('question', { questions: [{ question: 'x' }] }, undefined, { liveOnly: true })
    ).toEqual([]);
    expect(viewsOfTool('bash', { command: 'ls' }, undefined, { liveOnly: true })[0].kind).toBe(
      'terminal'
    );
  });
});
