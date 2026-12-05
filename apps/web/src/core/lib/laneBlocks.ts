import {
  getToolName,
  isDynamicToolUIPart,
  isReasoningUIPart,
  isTextUIPart,
  isToolUIPart,
} from 'ai';
import type { LaneForm, LaneMessage, ViewDescriptor } from '@lane/lane-protocol';
import { approvalView, questionView } from '@lane/lane-views';
import type { QuestionViewProps } from '@lane/lane-protocol';
import type { Block, SessionMessageInfo, StepInfo, TokenUsage, ToolStatus } from './blocks';
import { readPersistedViews } from './views';

function tokensOf(message: LaneMessage): TokenUsage | undefined {
  const steps = message.metadata?.steps;
  if (!steps?.length) return undefined;
  const sum = steps.reduce(
    (acc, step) => ({
      input: acc.input + step.tokens.input,
      output: acc.output + step.tokens.output,
      total: acc.total + step.tokens.total,
    }),
    { input: 0, output: 0, total: 0 }
  );
  return { ...sum, reasoning: 0, cache: { read: 0, write: 0 } };
}

function timeOf(message: LaneMessage): SessionMessageInfo['time'] {
  const steps = message.metadata?.steps ?? [];
  const last = steps[steps.length - 1];
  return {
    created: message.metadata?.created ?? 0,
    ...(last?.ended ? { completed: last.ended } : {}),
    ...(last?.firstToken ? { firstToken: last.firstToken } : {}),
    ...(last?.ended ? { streamed: last.ended } : {}),
  };
}

function textId(message: LaneMessage, part: unknown, index: number): string {
  return `msg:${message.id}:${index}`;
}

/** 把 UIMessage 历史投影成对话 Block；压缩 system 消息与表单工具不生成气泡。 */
export function blocksFromUIMessages(messages: LaneMessage[]): Block[] {
  const blocks: Block[] = [];
  for (const message of messages) {
    if (message.role === 'user') {
      // 文件清单 part 只给模型看；界面用 metadata.files 渲染顶部标签。
      const text = message.parts
        .filter(isTextUIPart)
        .filter(
          (part) =>
            (part.providerMetadata as { lane?: { kind?: string } } | undefined)?.lane?.kind !==
            'files'
        )
        .map((part) => part.text)
        .join('\n');
      if (!text.trim() && !message.metadata?.files?.length) continue;
      blocks.push({
        id: `msg:${message.id}`,
        kind: 'user',
        text,
        skills: message.metadata?.skills,
        files: message.metadata?.files,
        meta: { at: message.metadata?.created },
      });
      continue;
    }
    if (message.role === 'system') {
      if (message.metadata?.kind === 'compaction') continue;
      const text = message.parts
        .filter(isTextUIPart)
        .map((part) => part.text)
        .join('\n');
      if (text.trim()) {
        blocks.push({
          id: `msg:${message.id}`,
          kind: 'notice',
          text,
          meta: { at: message.metadata?.created },
        });
      }
      continue;
    }
    if (message.role !== 'assistant') continue;

    const shared = {
      messageID: message.id,
      at: message.metadata?.created,
      end: timeOf(message).completed,
    };
    message.parts.forEach((part, index) => {
      if (isTextUIPart(part)) {
        if (!part.text.trim()) return;
        blocks.push({
          id: textId(message, part, index),
          kind: 'text',
          text: part.text,
          meta: shared,
        });
        return;
      }
      if (isReasoningUIPart(part)) {
        if (!part.text.trim()) return;
        blocks.push({
          id: textId(message, part, index),
          kind: 'reasoning',
          text: part.text,
          meta: shared,
        });
        return;
      }
      if (part.type === 'steering-message') {
        const text = part.parts
          .filter(isTextUIPart)
          .map((item) => item.text)
          .join('\n');
        if (text.trim()) {
          // steer: 前缀不参与「重新生成」的 msg: 判定。
          blocks.push({
            id: `steer:${part.id}`,
            kind: 'user',
            text,
            steered: true,
            meta: shared,
          });
        }
        return;
      }
      if (!isToolUIPart(part) && !isDynamicToolUIPart(part)) return;
      const name = getToolName(part);
      if (name === 'question') return;
      const status: ToolStatus =
        part.state === 'output-available'
          ? 'ok'
          : part.state === 'output-error' || part.state === 'output-denied'
            ? 'error'
            : 'running';
      const views = readPersistedViews(part.toolMetadata);
      blocks.push({
        id: `tool:${part.toolCallId}`,
        kind: 'tool',
        name,
        status,
        detail:
          part.state === 'output-available'
            ? typeof part.output === 'string'
              ? part.output
              : JSON.stringify(part.output)
            : part.state === 'output-error'
              ? part.errorText
              : JSON.stringify(part.input ?? {}, null, 2),
        input: part.input,
        ...(part.state === 'output-available' ? { output: part.output } : {}),
        ...(views ? { views } : {}),
        meta: shared,
      });
    });
  }
  return blocks;
}

/** 从 assistant metadata.steps 生成轨迹 step 汇总。 */
export function stepsFromUIMessages(messages: LaneMessage[]): Record<string, StepInfo> {
  const steps: Record<string, StepInfo> = {};
  for (const message of messages) {
    if (message.role !== 'assistant') continue;
    const meta = message.metadata;
    const list = meta?.steps;
    if (!list?.length) continue;
    const last = list[list.length - 1];
    steps[message.id] = {
      messageID: message.id,
      agent: meta?.agent,
      model: meta?.model ? `${meta.model.providerID}/${meta.model.id}` : undefined,
      started: list[0].started,
      firstToken: list.find((step) => step.firstToken !== undefined)?.firstToken,
      ended: last.ended,
      finish: last.finish,
      error: meta?.error?.message,
      tokens: tokensOf(message),
      cost: list.reduce((sum, step) => sum + step.cost, 0),
    };
  }
  return steps;
}

/** 待处理的工具审批：描述符只依赖消息里持久化的工具名与参数。 */
export type PendingApproval = {
  view: ViewDescriptor;
  /** 审批 id；没有 approval.id 时回落到 toolCallId。 */
  id: string;
  toolCallId: string;
  toolName: string;
  input: unknown;
};

export function approvalViewsFromUIMessages(messages: LaneMessage[]): PendingApproval[] {
  const approvals: PendingApproval[] = [];
  for (const message of messages) {
    if (message.role !== 'assistant') continue;
    for (const part of message.parts) {
      if (
        (!isToolUIPart(part) && !isDynamicToolUIPart(part)) ||
        part.state !== 'approval-requested'
      ) {
        continue;
      }
      const toolName = getToolName(part);
      const view = approvalView(toolName, part.input);
      if (!view) continue;
      approvals.push({
        view,
        id: part.approval?.id ?? part.toolCallId,
        toolCallId: part.toolCallId,
        toolName,
        input: part.input,
      });
    }
  }
  return approvals;
}

/** 挂起中的 question 表单：描述符优先取落库版本，没有时从工具输入现场生成。 */
export type PendingQuestion = { view: ViewDescriptor; form: LaneForm };

export function questionViewsFromUIMessages(messages: LaneMessage[]): PendingQuestion[] {
  const questions: PendingQuestion[] = [];
  for (const message of messages) {
    if (message.role !== 'assistant') continue;
    for (const part of message.parts) {
      if ((!isToolUIPart(part) && !isDynamicToolUIPart(part)) || getToolName(part) !== 'question') {
        continue;
      }
      if (part.state !== 'input-available' || !part.input) continue;
      const view =
        readPersistedViews(part.toolMetadata)?.find((item) => item.kind === 'question') ??
        questionView('question', part.input);
      if (!view) continue;
      const props = view.props as QuestionViewProps;
      questions.push({
        view,
        form: {
          id: part.toolCallId,
          sessionID: '',
          title: props.title,
          fields: props.fields,
        },
      });
    }
  }
  return questions;
}

/** 待回答的 question 工具表单。 */
export function formsFromUIMessages(messages: LaneMessage[]): LaneForm[] {
  return questionViewsFromUIMessages(messages).map((question) => question.form);
}

/** LaneMessage → 轨迹适配形状。 */
export function toSessionMessageInfo(message: LaneMessage): SessionMessageInfo {
  const base: SessionMessageInfo = { id: message.id, type: 'system', time: timeOf(message) };
  if (message.role === 'user') {
    return {
      ...base,
      type: 'user',
      text: message.parts
        .filter(isTextUIPart)
        .map((part) => part.text)
        .join('\n'),
      skills: message.metadata?.skills,
    };
  }
  if (message.role === 'system' && message.metadata?.kind === 'compaction') {
    const summary = message.parts.find(isTextUIPart)?.text ?? '';
    return {
      ...base,
      type: 'compaction',
      status: 'completed',
      reason: message.metadata.compaction?.reason,
      summary,
    };
  }
  if (message.role !== 'assistant') {
    return {
      ...base,
      text: message.parts
        .filter(isTextUIPart)
        .map((part) => part.text)
        .join('\n'),
    };
  }

  const meta = message.metadata;
  const list = meta?.steps ?? [];
  const last = list[list.length - 1];
  const content: any[] = [];
  for (const part of message.parts) {
    if (isTextUIPart(part)) {
      content.push({
        type: 'text',
        text: part.text,
        time: { created: base.time.created, completed: base.time.completed },
      });
      continue;
    }
    if (isReasoningUIPart(part)) {
      content.push({
        type: 'reasoning',
        text: part.text,
        time: { created: base.time.created, completed: base.time.completed },
      });
      continue;
    }
    if (!isToolUIPart(part) && !isDynamicToolUIPart(part)) continue;
    const status =
      part.state === 'output-available'
        ? 'completed'
        : part.state === 'output-error' || part.state === 'output-denied'
          ? 'error'
          : 'running';
    content.push({
      type: 'tool',
      id: part.toolCallId,
      name: getToolName(part),
      time: { created: base.time.created, completed: base.time.completed },
      state: {
        status,
        input: part.input,
        ...(part.state === 'output-available' ? { content: part.output } : {}),
        ...(part.state === 'output-error' ? { content: part.errorText } : {}),
      },
    });
  }

  return {
    ...base,
    type: 'assistant',
    agent: meta?.agent,
    model: meta?.model,
    context: meta?.context,
    finish: last?.finish,
    error: meta?.error?.message,
    tokens: tokensOf(message),
    cost: list.reduce((sum, step) => sum + step.cost, 0),
    content,
  };
}
