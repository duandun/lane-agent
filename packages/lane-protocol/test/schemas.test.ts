import { describe, expect, it } from 'vitest';
import { LaneErrorSchema, SessionInfoSchema, uiMessageSchema } from '@lane/lane-protocol';

const session = { id: 's1', title: '会话', createdAt: 1, updatedAt: 2, location: '/workspace' };

describe('SessionInfoSchema', () => {
  it('接受合法会话', () => {
    expect(SessionInfoSchema.safeParse(session).success).toBe(true);
  });

  it('拒绝缺失或类型错误的字段', () => {
    const { title: _title, ...missingTitle } = session;
    expect(SessionInfoSchema.safeParse(missingTitle).success).toBe(false);
    expect(SessionInfoSchema.safeParse({ ...session, createdAt: '1' }).success).toBe(false);
  });
});

describe('LaneErrorSchema', () => {
  it('接受合法错误体', () => {
    expect(
      LaneErrorSchema.safeParse({ code: 'upstream', message: '失败', retryable: true }).success
    ).toBe(true);
  });

  it('拒绝未知 code', () => {
    expect(
      LaneErrorSchema.safeParse({ code: 'teapot', message: '失败', retryable: false }).success
    ).toBe(false);
  });
});

describe('uiMessageSchema', () => {
  it('接受合法 UIMessage', () => {
    const message = {
      id: 'm1',
      role: 'user',
      metadata: { source: 'test' },
      parts: [{ type: 'text', text: 'hi' }],
    };
    expect(uiMessageSchema.safeParse(message).success).toBe(true);
  });

  it('缺少 parts 失败', () => {
    expect(uiMessageSchema.safeParse({ id: 'm1', role: 'user' }).success).toBe(false);
  });

  it('拒绝非法 role 或非对象 part', () => {
    expect(uiMessageSchema.safeParse({ id: 'm1', role: 'tool', parts: [] }).success).toBe(false);
    expect(uiMessageSchema.safeParse({ id: 'm1', role: 'user', parts: ['text'] }).success).toBe(
      false
    );
  });
});
