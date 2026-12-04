import { describe, expect, it } from 'vitest';
import type { LaneMessage } from '@lane/lane-protocol';
import {
  approvalViewsFromUIMessages,
  blocksFromUIMessages,
  formsFromUIMessages,
  questionViewsFromUIMessages,
  stepsFromUIMessages,
  toSessionMessageInfo,
} from '@core/lib/laneBlocks';

const user = (): LaneMessage => ({
  id: 'u1',
  role: 'user',
  metadata: { created: 1, skills: [{ id: 'demo', name: '演示' }] },
  parts: [{ type: 'text', text: '你好' }],
});

const assistant = (): LaneMessage => ({
  id: 'a1',
  role: 'assistant',
  metadata: {
    created: 2,
    model: { providerID: 'p', id: 'm' },
    agent: 'build',
    steps: [
      {
        index: 0,
        started: 10,
        ended: 20,
        firstToken: 12,
        finish: 'stop',
        tokens: { input: 3, output: 4, total: 7 },
        cost: 0.1,
      },
    ],
  },
  parts: [
    { type: 'reasoning', text: '想' },
    { type: 'text', text: '答' },
    {
      type: 'tool-write',
      toolCallId: 'c1',
      state: 'output-available',
      input: { path: 'a.txt' },
      output: { path: 'a.txt' },
    } as any,
  ],
});

describe('blocksFromUIMessages', () => {
  it('投影 user/assistant 并保留技能标记', () => {
    const blocks = blocksFromUIMessages([user(), assistant()]);
    expect(blocks[0]).toMatchObject({ kind: 'user', text: '你好', skills: [{ id: 'demo' }] });
    expect(blocks.map((block) => block.kind)).toEqual(['user', 'reasoning', 'text', 'tool']);
    expect(blocks[3]).toMatchObject({ kind: 'tool', name: 'write', status: 'ok' });
  });

  it('持久化的视图描述符随工具 block 投影，非法描述符被忽略', () => {
    const view = {
      kind: 'file-diff',
      version: 1,
      props: { path: 'a.txt', oldText: '', newText: 'a' },
    };
    const stored = assistant();
    stored.parts[2] = { ...stored.parts[2], toolMetadata: { laneViews: [view] } } as any;
    expect(blocksFromUIMessages([stored]).find((block) => block.kind === 'tool')).toMatchObject({
      kind: 'tool',
      views: [view],
    });

    const broken = assistant();
    broken.parts[2] = {
      ...broken.parts[2],
      toolMetadata: { laneViews: [{ kind: 'file-diff' }] },
    } as any;
    expect(
      blocksFromUIMessages([broken]).find((block) => block.kind === 'tool')
    ).not.toHaveProperty('views');
  });

  it('持久化的终端视图随工具 block 投影（历史回放）', () => {
    const view = {
      kind: 'terminal',
      version: 1,
      props: { command: 'echo hi', stdout: 'hi\n', stderr: '', code: 0 },
    };
    const stored = assistant();
    stored.parts[2] = {
      ...stored.parts[2],
      type: 'tool-bash',
      toolCallId: 'b1',
      input: { command: 'echo hi' },
      output: { code: 0, stdout: 'hi\n', stderr: '' },
      toolMetadata: { laneViews: [view] },
    } as any;
    expect(blocksFromUIMessages([stored]).find((block) => block.kind === 'tool')).toMatchObject({
      kind: 'tool',
      name: 'bash',
      output: { code: 0, stdout: 'hi\n', stderr: '' },
      views: [view],
    });
  });

  it('持久化的搜索视图随工具 block 投影（历史回放）', () => {
    const view = {
      kind: 'search',
      version: 1,
      props: {
        mode: 'grep',
        pattern: 'beta',
        matches: [{ path: 'a.ts', line: 2, text: 'beta' }],
        total: 1,
      },
    };
    const stored = assistant();
    stored.parts[2] = {
      ...stored.parts[2],
      type: 'tool-grep',
      toolCallId: 'g1',
      input: { pattern: 'beta' },
      output: { matches: [{ path: 'a.ts', line: 2, text: 'beta' }] },
      toolMetadata: { laneViews: [view] },
    } as any;
    expect(blocksFromUIMessages([stored]).find((block) => block.kind === 'tool')).toMatchObject({
      kind: 'tool',
      name: 'grep',
      views: [view],
    });
  });

  it('持久化的 Web 视图随工具 block 投影（历史回放）', () => {
    const view = {
      kind: 'web',
      version: 1,
      props: {
        query: 'lane',
        sources: [{ title: 'Lane', url: 'https://lane.dev', snippet: '摘要' }],
      },
    };
    const stored = assistant();
    stored.parts[2] = {
      ...stored.parts[2],
      type: 'tool-web_search',
      toolCallId: 'w1',
      input: { query: 'lane' },
      output: { results: [{ title: 'Lane', url: 'https://lane.dev', snippet: '摘要' }] },
      toolMetadata: { laneViews: [view] },
    } as any;
    expect(blocksFromUIMessages([stored]).find((block) => block.kind === 'tool')).toMatchObject({
      kind: 'tool',
      name: 'web_search',
      views: [view],
    });
  });

  it('approval-requested 生成审批视图，回放只依赖消息里的工具名和参数', () => {
    const pending: LaneMessage = {
      id: 'a-approval',
      role: 'assistant',
      metadata: { created: 5 },
      parts: [
        {
          type: 'tool-bash',
          toolCallId: 't1',
          state: 'approval-requested',
          input: { command: 'echo hi' },
          approval: { id: 'ap1' },
        } as any,
      ],
    };
    expect(approvalViewsFromUIMessages([pending])).toEqual([
      {
        view: {
          kind: 'approval',
          version: 1,
          props: { toolName: 'bash', input: { command: 'echo hi' } },
        },
        id: 'ap1',
        toolCallId: 't1',
        toolName: 'bash',
        input: { command: 'echo hi' },
      },
    ]);

    const done: LaneMessage = {
      ...pending,
      parts: [
        {
          ...pending.parts[0],
          state: 'output-available',
          output: { code: 0, stdout: '', stderr: '' },
        } as any,
      ],
    };
    expect(approvalViewsFromUIMessages([done])).toEqual([]);
  });

  it('追问 part 投影成带 steered 标记的用户 block，位置跟在所属输出处', () => {
    const steered: LaneMessage = {
      id: 'a2',
      role: 'assistant',
      metadata: { created: 4 },
      parts: [
        { type: 'text', text: '前半' },
        { type: 'steering-message', id: 's1', parts: [{ type: 'text', text: '改用 B' }] },
        { type: 'text', text: '后半' },
      ],
    };
    const blocks = blocksFromUIMessages([steered]);
    expect(blocks.map((block) => block.kind)).toEqual(['text', 'user', 'text']);
    expect(blocks[1]).toMatchObject({
      id: 'steer:s1',
      kind: 'user',
      text: '改用 B',
      steered: true,
    });
  });

  it('question 与 compression 不生成气泡/表单在待回答时出现', () => {
    const question: LaneMessage = {
      id: 'q1',
      role: 'assistant',
      metadata: { created: 3 },
      parts: [
        {
          type: 'tool-question',
          toolCallId: 'f1',
          state: 'input-available',
          input: { questions: [{ question: '选？', options: [{ label: 'A' }] }] },
        } as any,
      ],
    };
    expect(blocksFromUIMessages([question])).toEqual([]);
    const forms = formsFromUIMessages([question]);
    expect(forms[0]).toMatchObject({ id: 'f1', fields: [{ key: 'q0', type: 'string' }] });

    const liveQuestion = questionViewsFromUIMessages([question])[0]!;
    expect(liveQuestion.view).toMatchObject({
      kind: 'question',
      version: 1,
      props: {
        title: '问题',
        fields: [
          {
            key: 'q0',
            description: '选？',
            type: 'string',
            options: [{ value: 'A', label: 'A' }],
            custom: true,
          },
        ],
      },
    });

    const storedQuestion = {
      ...question,
      parts: [
        {
          ...question.parts[0],
          toolMetadata: { laneViews: [liveQuestion.view] },
        },
      ],
    } as LaneMessage;
    expect(questionViewsFromUIMessages([storedQuestion])[0]?.view).toEqual(liveQuestion.view);

    const answered: LaneMessage = {
      ...question,
      parts: [
        {
          type: 'tool-question',
          toolCallId: 'f1',
          state: 'output-available',
          input: question.parts[0],
          output: { answers: [['A']] },
        } as any,
      ],
    };
    expect(formsFromUIMessages([answered])).toEqual([]);

    const compaction: LaneMessage = {
      id: 'c1',
      role: 'system',
      metadata: {
        created: 4,
        kind: 'compaction',
        compaction: { reason: 'auto', before: 1, after: 1 },
      },
      parts: [{ type: 'text', text: '摘要' }],
    };
    expect(blocksFromUIMessages([compaction])).toEqual([]);

    const notice: LaneMessage = {
      id: 'n1',
      role: 'system',
      metadata: { created: 5, kind: 'notice' },
      parts: [{ type: 'text', text: '已达到单轮 8 步上限' }],
    };
    expect(blocksFromUIMessages([notice])).toEqual([
      expect.objectContaining({ kind: 'notice', text: '已达到单轮 8 步上限' }),
    ]);
  });
});

describe('stepsFromUIMessages / toSessionMessageInfo', () => {
  it('step 汇总与轨迹适配使用 metadata', () => {
    const steps = stepsFromUIMessages([assistant()]);
    expect(steps.a1).toMatchObject({
      messageID: 'a1',
      agent: 'build',
      model: 'p/m',
      started: 10,
      firstToken: 12,
      ended: 20,
      finish: 'stop',
      tokens: { input: 3, output: 4, total: 7 },
      cost: 0.1,
    });

    const info = toSessionMessageInfo(assistant());
    expect(info).toMatchObject({
      type: 'assistant',
      time: { created: 2, completed: 20 },
      agent: 'build',
      model: { providerID: 'p', id: 'm' },
    });
    expect(info.content?.map((part) => part.type)).toEqual(['reasoning', 'text', 'tool']);
    for (const type of ['reasoning', 'text']) {
      expect(info.content?.find((part) => part.type === type)?.time).toMatchObject({
        created: 2,
        completed: 20,
      });
    }
  });
});

describe('用户消息的文件标签', () => {
  it('隐藏给模型看的文件清单 part，并用 metadata.files 生成标签', () => {
    const message: LaneMessage = {
      id: 'u2',
      role: 'user',
      metadata: { created: 5, files: ['a.md', 'b.pdf'] },
      parts: [
        {
          type: 'text',
          text: '已上传到工作目录：`a.md`、`b.pdf`',
          providerMetadata: { lane: { kind: 'files' } },
        },
        { type: 'text', text: '总结这两个文件' },
      ],
    };
    const blocks = blocksFromUIMessages([message]);
    expect(blocks).toHaveLength(1);
    expect(blocks[0]).toMatchObject({
      kind: 'user',
      text: '总结这两个文件',
      files: ['a.md', 'b.pdf'],
    });
  });
});
