import { randomUUID } from 'node:crypto';
import { APICallError } from 'ai';
import type { LaneMessage, LaneModelInfo } from '@lane/lane-protocol';

/** 粗略估算：字符数 / 2，偏保守，宁可早压缩。 */
export function estimateTokens(messages: LaneMessage[], instructions: string[]): number {
  return Math.ceil((JSON.stringify(messages).length + instructions.join('').length) / 2);
}

/** 发送前压缩和 step 前裁剪共用的上下文预算。 */
export function contextBudget(limit: LaneModelInfo['limit']): number {
  return Math.max(0, limit.context - Math.max(16_000, Math.floor(limit.context * 0.15)));
}

export function shouldCompact(tokens: number, limit: LaneModelInfo['limit']): boolean {
  return tokens > contextBudget(limit);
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
        { text?: unknown } | undefined;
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
          // 省略 reasoning：回放的思考常不在真实上下文里，只会撑大压缩请求。
          if (part.type === 'text') {
            return typeof part.text === 'string' ? part.text : '';
          }
          if (part.type.startsWith('tool-')) {
            return JSON.stringify({
              tool: part.type,
              input: (part as any).input,
              output: (part as any).output,
            }).slice(0, 2000);
          }
          return '';
        })
        .filter(Boolean)
        .join('\n');
      return `[${message.role}]\n${text}`;
    })
    .join('\n\n');
}

const FORMAT = `## Goal
[What is the user trying to accomplish? Can be multiple items if the session covers different tasks.]

## Constraints & Preferences
- [Any constraints, preferences, or requirements mentioned by the user]
- [Or "(none)" if none were mentioned]

## Progress
### Done
- [x] [Completed tasks/changes]

### In Progress
- [ ] [Current work]

### Blocked
- [Issues preventing progress, if any]

## Key Decisions
- **[Decision]**: [Brief rationale]

## Next Steps
1. [Ordered list of what should happen next]

## Critical Context
- [Any data, examples, or references needed to continue]
- [Or "(none)" if not applicable]

Keep each section concise and the whole summary under 2000 words. Preserve exact file paths, function names, and error messages. Write the summary in the same language as the conversation.`;

const PROMPT = `The conversation below is to be summarized. Create a structured context checkpoint summary that another LLM will use to continue the work.

Do NOT continue the conversation. Do NOT respond to any questions in the conversation. ONLY output the structured summary.

Use this EXACT format:

${FORMAT}

Conversation:
`;

const UPDATE_PROMPT = `The conversation below contains NEW messages to incorporate into the existing summary provided in the <previous-summary> tags.

Update the existing structured summary with new information. RULES:
- PRESERVE all existing information from the previous summary
- ADD new progress, decisions, and context from the new messages
- UPDATE the Progress section: move items from "In Progress" to "Done" when completed
- UPDATE "Next Steps" based on what was accomplished
- PRESERVE exact file paths, function names, and error messages
- If something is no longer relevant, you may remove it

Use this EXACT format:

${FORMAT}

<previous-summary>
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
  const { messages, summary: previous } = stripCompaction(input.messages);
  const keep = Math.max(1, input.keep ?? 6);
  if (messages.length <= keep) {
    // 没有更早的消息可摘要：保留原历史（包括已有压缩摘要）。
    return { messages: input.messages, before, after: before };
  }
  const older = messages.slice(0, -keep);
  const recent = messages.slice(-keep);

  let summary: string;
  try {
    const prompt = previous
      ? `${UPDATE_PROMPT}${previous}\n</previous-summary>\n\nConversation:\n`
      : PROMPT;
    summary = (await input.summarize(prompt + serialize(older), input.signal)).trim();
    if (!summary) throw new Error('摘要为空');
  } catch {
    summary = `[${older.length} earlier messages omitted]`;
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

/** 上游错误是不是上下文超长 / 请求体过大。 */
export function isContextOverflow(error: unknown): boolean {
  if (!APICallError.isInstance(error)) return false;
  // 一些 OpenAI 兼容网关对超长请求直接回 413，不区分 token 还是 body 大小。
  if (error.statusCode === 413) return true;
  const text = `${error.message}\n${error.responseBody ?? ''}`;
  return /context length|context window|too long|maximum.*token|exceed|entity too large|payload too large|request too large/i.test(
    text
  );
}
