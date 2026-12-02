import { z } from 'zod';
import type { LaneForm, LaneFormAnswer } from '@lane/lane-protocol';
import type { KernelTool } from './tools';

/** 表单提问的挂起函数。 */
export type AskForm = (
  form: LaneForm,
  ctx: { formID: string; signal?: AbortSignal }
) => Promise<LaneFormAnswer>;

const PromptSchema = z.object({
  question: z.string(),
  header: z.string().optional(),
  options: z
    .array(z.object({ label: z.string(), description: z.string().optional() }))
    .max(20)
    .default([]),
  multiple: z.boolean().optional(),
});

export const QuestionInput = z.object({
  questions: z.array(PromptSchema).min(1).max(5),
});
export type QuestionInputType = z.infer<typeof QuestionInput>;

/** 把模型的问题映射成交互表单；q0、q1… 是答案键。 */
export function toLaneForm(
  input: QuestionInputType,
  ids: { id: string; sessionID: string }
): LaneForm {
  return {
    id: ids.id,
    sessionID: ids.sessionID,
    title: '问题',
    fields: input.questions.map((question, index) => ({
      key: `q${index}`,
      title: question.header,
      description: question.question,
      type: question.multiple ? 'multiselect' : 'string',
      options: question.options.map((option) => ({
        value: option.label,
        label: option.label,
        description: option.description,
      })),
      custom: true,
    })),
  };
}

/** 表单答案 → 与问题顺序一致的字符串数组，供模型读取。 */
export function toAnswers(input: QuestionInputType, answer?: Record<string, unknown>): string[][] {
  return input.questions.map((_question, index) => {
    const value = answer?.[`q${index}`];
    if (value === undefined || value === null || value === '') return [];
    return Array.isArray(value) ? value.map(String) : [String(value)];
  });
}

export function makeQuestionTool(sessionID: string, ask: AskForm): KernelTool {
  return {
    name: 'question',
    description:
      'Ask the user structured questions to clarify requirements, collect preferences, or choose between implementation directions. Each question may have options; the user can also type a custom answer. Put the recommended option first and append “（推荐）” to its label.',
    schema: QuestionInput,
    requiresPermission: false,
    async execute(raw, ctx) {
      const input = QuestionInput.parse(raw);
      if (!ctx?.toolCallId) throw new Error('question 工具缺少 toolCallId');
      const form = toLaneForm(input, { id: ctx.toolCallId, sessionID });
      const answer = await ask(form, { formID: ctx.toolCallId, signal: ctx.abortSignal });
      if (answer.cancel) {
        return { answers: [], canceled: true, message: '用户取消了提问，可以继续或调整方案。' };
      }
      return { answers: toAnswers(input, answer.answer) };
    },
  };
}
