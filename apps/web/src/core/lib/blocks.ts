import type { ViewDescriptor } from '@lane/lane-protocol';

/** 轨迹需要的 token 统计；Lane 目前只有 input/output/total。 */
export type TokenUsage = {
  input: number;
  output: number;
  total: number;
  reasoning: number;
  cache: { read: number; write: number };
};

/** 轨迹适配后的消息形状，替代旧运行时的 SessionMessageInfo。 */
export type SessionMessageInfo = {
  id: string;
  type: string;
  time: { created: number; completed?: number; firstToken?: number; streamed?: number };
  text?: string;
  files?: Array<{ name?: string; mime?: string; data?: string }>;
  skills?: Array<{ id: string; name: string }>;
  agent?: string;
  model?: { providerID: string; id: string };
  finish?: string;
  tokens?: TokenUsage;
  cost?: number;
  content?: any[];
  status?: string;
  reason?: string;
  summary?: string;
  error?: unknown;
  retry?: { attempt: number; error: unknown };
  description?: string;
  context?: string[];
};

/** block 的时间与归属信息，供轨迹视图使用；对话渲染不依赖它。 */
export type BlockMeta = {
  at?: number;
  end?: number;
  messageID?: string;
};

export type Block =
  | {
      id: string;
      kind: 'user';
      text: string;
      skills?: SkillTag[];
      files?: string[];
      /** 运行中注入的追问，和普通用户消息区分展示。 */
      steered?: boolean;
      meta?: BlockMeta;
    }
  | { id: string; kind: 'text'; text: string; meta?: BlockMeta }
  | { id: string; kind: 'reasoning'; text: string; duration?: number; meta?: BlockMeta }
  | {
      id: string;
      kind: 'tool';
      name: string;
      status: ToolStatus;
      detail: string;
      input?: unknown;
      /** 工具原始输出；实时生成视图（如终端退出码）时使用。 */
      output?: unknown;
      /** 消息里持久化的视图描述符；实时流没有时由视图层现场生成。 */
      views?: ViewDescriptor[];
      meta?: BlockMeta;
    }
  | { id: string; kind: 'notice'; text: string; meta?: BlockMeta };

/** 一次 assistant step 的汇总信息：来自服务端消息或 step.* 事件。 */
export type StepInfo = {
  messageID: string;
  agent?: string;
  model?: string;
  started?: number;
  firstToken?: number;
  streamed?: number;
  ended?: number;
  finish?: string;
  tokens?: TokenUsage;
  cost?: number;
  error?: string;
  interrupted?: boolean;
};

export type SkillTag = { id: string; name: string };

export type ToolStatus = 'running' | 'ok' | 'error';

/** 插入 block；同 id 已存在时合并。 */
export function upsert(blocks: Block[], block: Block): Block[] {
  const index = blocks.findIndex((b) => b.id === block.id);
  if (index === -1) return [...blocks, block];
  const next = blocks.slice();
  next[index] = block;
  return next;
}

export function patch(blocks: Block[], id: string, fn: (block: Block) => Block): Block[] {
  const index = blocks.findIndex((b) => b.id === id);
  if (index === -1) return blocks;
  const next = blocks.slice();
  next[index] = fn(next[index]);
  return next;
}

function toolStatus(status: string | undefined): ToolStatus {
  if (status === 'completed') return 'ok';
  if (status === 'error') return 'error';
  return 'running';
}

function contentToText(content: unknown): string {
  if (!Array.isArray(content)) return '';
  const parts: string[] = [];
  for (const item of content) {
    if (!item || typeof item !== 'object') continue;
    if ('type' in item && item.type === 'text' && typeof item.text === 'string') {
      parts.push(item.text);
    }
  }
  return parts.join('\n');
}

function toolDetail(state: unknown): string {
  if (!state || typeof state !== 'object') return '';
  const value = state as Record<string, any>;
  if (value.status === 'completed' || value.status === 'error') {
    return contentToText(value.content);
  }
  return value.input ? JSON.stringify(value.input, null, 2) : '';
}

/**
 * 用服务端真值重建整个 block 列表。
 * 会话加载和每次运行结束后都会调用，把事件驱动的乐观列表与服务端
 * 实际持久化的内容对齐。
 */
export function blocksFromMessages(messages: SessionMessageInfo[]): Block[] {
  const blocks: Block[] = [];

  for (const message of messages) {
    if (message.type === 'user') {
      if ((message.text ?? '').trim() || message.files?.length) {
        blocks.push({
          id: `msg:${message.id}`,
          kind: 'user',
          text: message.text ?? '',
          skills: message.skills?.map(({ id, name }) => ({ id, name })),
          files: message.files?.map((file) => file.name ?? '附件'),
          meta: { at: message.time.created },
        });
      }
      continue;
    }

    if (message.type !== 'assistant') continue;

    const shared = {
      messageID: message.id,
      at: message.time.created,
      end: message.time.completed ?? message.time.streamed,
    };

    (message.content ?? []).forEach((part, index) => {
      if (part.type === 'text') {
        if (!part.text.trim()) return;
        blocks.push({
          id: `msg:${message.id}:t${index}`,
          kind: 'text',
          text: part.text,
          meta: shared,
        });
        return;
      }

      if (part.type === 'reasoning') {
        if (!part.text.trim()) return;
        const time = part.time;
        blocks.push({
          id: `msg:${message.id}:r${index}`,
          kind: 'reasoning',
          text: part.text,
          duration: time?.completed ? time.completed - time.created : undefined,
          meta: { ...shared, at: time?.created ?? shared.at, end: time?.completed ?? shared.end },
        });
        return;
      }

      if (part.type === 'tool') {
        blocks.push({
          id: `tool:${part.id}`,
          kind: 'tool',
          name: part.name,
          status: toolStatus(part.state?.status),
          detail: toolDetail(part.state),
          input: part.state?.input,
          meta: { ...shared, at: part.time.created, end: part.time.completed },
        });
      }
    });
  }

  return blocks;
}

/** 从服务端消息整理每个 assistant step 的耗时与用量，供轨迹视图合并实时事件。 */
export function stepsFromMessages(messages: SessionMessageInfo[]): Record<string, StepInfo> {
  const steps: Record<string, StepInfo> = {};
  for (const message of messages) {
    if (message.type !== 'assistant') continue;
    steps[message.id] = {
      messageID: message.id,
      agent: message.agent,
      model: message.model ? `${message.model.providerID}/${message.model.id}` : undefined,
      started: message.time.created,
      firstToken: message.time.firstToken,
      streamed: message.time.streamed,
      ended: message.time.completed,
      finish: message.finish,
      error: typeof message.error === 'string' ? message.error : undefined,
      tokens: message.tokens,
      cost: message.cost,
    };
  }
  return steps;
}
