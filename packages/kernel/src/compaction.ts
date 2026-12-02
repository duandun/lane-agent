import { randomUUID } from 'node:crypto';
import { APICallError } from 'ai';
import type { LaneMessage, LaneModelInfo } from '@lane/lane-protocol';

/** 粗略估算：字符数 / 2，偏保守，宁可早压缩。 */
export function estimateTokens(messages: LaneMessage[], instructions: string[]): number {
  return Math.ceil((JSON.stringify(messages).length + instructions.join('').length) / 2);
}

export function shouldCompact(tokens: number, limit: LaneModelInfo['limit']): boolean {
  const budget = limit.context - Math.max(16_000, Math.floor(limit.context * 0.15));
  return tokens > budget;
}

/** 去掉压缩 system 消息，返回剩余历史与最后一条摘要。 */
export function stripCompaction(messages: LaneMessage[]): {
  messages: LaneMessage[];
  summary?: string;
} {
  const kept: LaneMessage[] = [];
  let summary: string | undefined;
  for (const message of messages) {
    if (message.metadata?.kind === 'compaction') {
      const text = message.parts.find((part) => part.type === 'text') as
        | { text?: unknown }
        | undefined;
      if (typeof text?.text === 'string') summary = text.text;
      continue;
    }
    kept.push(message);
  }
  return { messages: kept, summary };
}

function serialize(messages: LaneMessage[]): string {
  return messages
    .map((message) => {
      const text = message.parts
        .map((part) => {
          if (part.type === 'text' || part.type === 'reasoning') {
            return typeof part.text === 'string' ? part.text : '';
          }
          if (part.type.startsWith('tool-')) {
            return JSON.stringify({ tool: part.type, input: (part as any).input, output: (part as any).output }).slice(0, 4000);
          }
          return '';
        })
        .filter(Boolean)
        .join('\n');
      return `[${message.role}]\n${text}`;
    })
    .join('\n\n');
}

const PROMPT = `把下面的对话压缩成中文摘要，供后续继续工作使用。
保留：用户目标、已做决定、改动过的文件、未完成事项、关键错误与结论。
不要编造，不要逐句复述，不超过 2000 字。

对话：
`;

export async function compactHistory(input: {
  messages: LaneMessage[];
  instructions: string[];
  reason: 'auto' | 'overflow';
  keep?: number;
  summarize: (prompt: string, signal?: AbortSignal) => Promise<string>;
  signal?: AbortSignal;
}): Promise<{ messages: LaneMessage[]; before: number; after: number }> {
  const before = estimateTokens(input.messages, input.instructions);
  const { messages } = stripCompaction(input.messages);
  const keep = Math.max(1, input.keep ?? 6);
  if (messages.length <= keep) {
    // 没有更早的消息可摘要：保留原历史（包括已有压缩摘要）。
    return { messages: input.messages, before, after: before };
  }
  const older = messages.slice(0, -keep);
  const recent = messages.slice(-keep);

  let summary: string;
  try {
    summary = (await input.summarize(PROMPT + serialize(older), input.signal)).trim();
    if (!summary) throw new Error('摘要为空');
  } catch {
    summary = `[更早的 ${older.length} 条消息已省略]`;
  }

  const compaction: LaneMessage = {
    id: randomUUID(),
    role: 'system',
    metadata: {
      created: Date.now(),
      kind: 'compaction',
      compaction: { reason: input.reason, before, after: 0 },
    },
    parts: [{ type: 'text', text: summary }],
  };
  const next = [compaction, ...recent];
  const after = estimateTokens(next, input.instructions);
  compaction.metadata = {
    ...(compaction.metadata as object),
    compaction: { reason: input.reason, before, after },
  } as LaneMessage['metadata'];
  return { messages: next, before, after };
}

/** 上游错误是不是上下文超长。 */
export function isContextOverflow(error: unknown): boolean {
  if (!APICallError.isInstance(error)) return false;
  return /context length|context window|too long|maximum.*token|exceed/i.test(error.message);
}
