import { describe, expect, it } from 'vitest';
import { APICallError } from 'ai';
import type { LaneMessage } from '@lane/lane-protocol';
import {
  compactHistory,
  contextBudget,
  estimateTokens,
  isContextOverflow,
  shouldCompact,
  stripCompaction,
} from '../src/agent/compaction';

const msg = (id: string, text: string): LaneMessage => ({
  id,
  role: 'user',
  parts: [{ type: 'text', text }],
});

describe('estimate / shouldCompact', () => {
  it('按字符估算并判断阈值', () => {
    const messages = [msg('a', 'x'.repeat(100))];
    const tokens = estimateTokens(messages, ['y'.repeat(100)]);
    expect(tokens).toBe(Math.ceil((JSON.stringify(messages).length + 100) / 2));
    expect(shouldCompact(100_000, { context: 1_000_000, output: 1 })).toBe(false);
    expect(shouldCompact(100_000, { context: 100_000, output: 1 })).toBe(true);
    expect(contextBudget({ context: 200_000, output: 1 })).toBe(170_000);
    expect(contextBudget({ context: 10_000, output: 1 })).toBe(0);
  });
});

describe('compactHistory', () => {
  const history = Array.from({ length: 10 }, (_, i) => msg(`m${i}`, `第${i}条`));

  it('保留最近 6 条并生成 compaction system 消息', async () => {
    const result = await compactHistory({
      messages: history,
      instructions: ['指令'],
      reason: 'auto',
      summarize: async () => '摘要内容',
    });
    expect(result.messages).toHaveLength(7);
    expect(result.messages[0]).toMatchObject({
      role: 'system',
      metadata: { kind: 'compaction', compaction: { reason: 'auto' } },
    });
    expect(result.messages.slice(1).map((m) => m.id)).toEqual(['m4', 'm5', 'm6', 'm7', 'm8', 'm9']);
    expect(result.before).toBeTypeOf('number');
    expect(result.after).toBeTypeOf('number');
    expect((result.messages[0].parts[0] as { text: string }).text).toBe('摘要内容');
  });

  it('摘要失败退化为机械截断', async () => {
    const result = await compactHistory({
      messages: history,
      instructions: [],
      reason: 'overflow',
      summarize: async () => {
        throw new Error('boom');
      },
    });
    expect((result.messages[0].parts[0] as { text: string }).text).toContain(
      '4 earlier messages omitted'
    );
    expect(result.messages).toHaveLength(7);
  });

  it('再次压缩时把旧摘要交给 summarize 合并', async () => {
    const compacted: LaneMessage = {
      id: 'c',
      role: 'system',
      metadata: { created: 1, kind: 'compaction' },
      parts: [{ type: 'text', text: '旧摘要' }],
    };
    let prompt = '';
    await compactHistory({
      messages: [compacted, ...history],
      instructions: [],
      reason: 'auto',
      summarize: async (input) => {
        prompt = input;
        return '新摘要';
      },
    });
    expect(prompt).toContain('<previous-summary>\n旧摘要\n</previous-summary>');
    expect(prompt).toContain('## Goal');
  });

  it('序列化时省略 reasoning', async () => {
    const withReasoning: LaneMessage = {
      id: 'r',
      role: 'assistant',
      parts: [
        { type: 'reasoning', text: '内部推理' },
        { type: 'text', text: '可见回答' },
      ],
    } as LaneMessage;
    let prompt = '';
    await compactHistory({
      messages: [withReasoning, ...history],
      instructions: [],
      reason: 'auto',
      summarize: async (input) => {
        prompt = input;
        return '摘要';
      },
    });
    expect(prompt).toContain('可见回答');
    expect(prompt).not.toContain('内部推理');
  });

  it('stripCompaction 去掉 system 消息并取回摘要', () => {
    const compacted: LaneMessage = {
      id: 'c',
      role: 'system',
      metadata: { created: 1, kind: 'compaction' },
      parts: [{ type: 'text', text: '摘要' }],
    };
    expect(stripCompaction([compacted, ...history.slice(-2)])).toEqual({
      messages: history.slice(-2),
      summary: '摘要',
    });
  });
});

describe('isContextOverflow', () => {
  it('只认 APICallError 且文案匹配', () => {
    const api = new APICallError({
      message: 'context length exceeded',
      url: 'http://x',
      requestBodyValues: {},
      statusCode: 400,
      responseBody: '',
      isRetryable: false,
    });
    expect(isContextOverflow(api)).toBe(true);
    expect(isContextOverflow(new Error('context length exceeded'))).toBe(false);
    // 部分 OpenAI 兼容网关用 413 / Request Entity Too Large 表示超长。
    expect(
      isContextOverflow(
        new APICallError({
          message: 'code=413, message=Request Entity Too Large',
          url: 'http://x',
          requestBodyValues: {},
          statusCode: 413,
          responseBody: '{"error":{"code":413,"message":"Request Entity Too Large"}}',
          isRetryable: false,
        })
      )
    ).toBe(true);
    expect(
      isContextOverflow(
        new APICallError({
          message: 'bad gateway',
          url: 'http://x',
          requestBodyValues: {},
          statusCode: 502,
          responseBody: '',
          isRetryable: false,
        })
      )
    ).toBe(false);
    expect(
      isContextOverflow(
        new APICallError({
          message: 'bad request',
          url: 'http://x',
          requestBodyValues: {},
          statusCode: 400,
          responseBody: '',
          isRetryable: false,
        })
      )
    ).toBe(false);
  });
});
