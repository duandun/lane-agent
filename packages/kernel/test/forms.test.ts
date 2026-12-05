import { describe, expect, it } from 'vitest';
import {
  makeQuestionTool,
  toAnswers,
  toLaneForm,
  type QuestionInputType,
} from '../src/tools/forms';

const input: QuestionInputType = {
  questions: [
    {
      question: '选哪个？',
      header: '方案',
      options: [{ label: 'A' }, { label: 'B', description: '次选' }],
    },
    { question: '还要什么？', multiple: true, options: [{ label: 'X' }, { label: 'Y' }] },
  ],
};

describe('toLaneForm', () => {
  it('映射成 q0/q1，单选与多选类型正确', () => {
    const form = toLaneForm(input, { id: 'c1', sessionID: 's1' });
    expect(form).toMatchObject({ id: 'c1', sessionID: 's1', title: '问题' });
    expect(form.fields[0]).toMatchObject({
      key: 'q0',
      title: '方案',
      description: '选哪个？',
      type: 'string',
      custom: true,
    });
    expect(form.fields[0].options?.map((option) => option.value)).toEqual(['A', 'B']);
    expect(form.fields[1]).toMatchObject({ key: 'q1', type: 'multiselect' });
  });

  it('答案按问题顺序归一化成字符串数组', () => {
    expect(toAnswers(input, { q0: 'A', q1: ['X', 'Y'] })).toEqual([['A'], ['X', 'Y']]);
    expect(toAnswers(input, {})).toEqual([[], []]);
  });
});

describe('makeQuestionTool', () => {
  it('挂起等待答案并返回 answers', async () => {
    const seen: unknown[] = [];
    const tool = makeQuestionTool('s1', async (form, ctx) => {
      seen.push(form, ctx);
      return { formID: ctx.formID, answer: { q0: 'A' } };
    });
    const result = await tool.execute(input, { toolCallId: 'c1' });
    expect(result).toEqual({ answers: [['A'], []] });
    expect((seen[0] as any).id).toBe('c1');
    expect((seen[1] as any).formID).toBe('c1');
  });

  it('取消返回空答案与 canceled', async () => {
    const tool = makeQuestionTool('s1', async (_form, ctx) => ({
      formID: ctx.formID,
      cancel: true,
    }));
    await expect(tool.execute(input, { toolCallId: 'c1' })).resolves.toMatchObject({
      answers: [],
      canceled: true,
    });
  });
});
