import { describe, expect, it } from 'vitest';
import {
  EVENT,
  LaneErrorSchema,
  LaneEventSchema,
  PermissionRequestSchema,
  SessionInfoSchema,
  parseEvent,
  safeParseEvent,
  uiMessageSchema,
} from '@lane/lane-protocol';

const session = { id: 's1', title: '会话', createdAt: 1, updatedAt: 2, location: '/workspace' };

const ev = (type: string, data: unknown) => ({
  id: 'e1',
  seq: 1,
  created: 1_700_000_000_000,
  type,
  data,
});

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

describe('PermissionRequestSchema', () => {
  it('接受合法审批请求', () => {
    expect(
      PermissionRequestSchema.safeParse({ id: 'p1', toolName: 'bash', input: { command: 'ls' } })
        .success
    ).toBe(true);
  });

  it('拒绝缺 toolName 的请求', () => {
    expect(PermissionRequestSchema.safeParse({ id: 'p1', input: {} }).success).toBe(false);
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

describe('LaneEventSchema / parseEvent', () => {
  it('接受合法事件并原样返回', () => {
    const event = ev(EVENT.TextDelta, { id: 't1', delta: 'hi' });
    expect(parseEvent(event)).toEqual(event);
  });

  it('parseEvent 对坏 payload 抛错', () => {
    expect(() => parseEvent(ev(EVENT.TextDelta, { id: 't1' }))).toThrow();
    expect(() => parseEvent({ ...ev(EVENT.TurnStarted, {}), seq: '1' })).toThrow();
    expect(() => parseEvent(ev('unknown.event', {}))).toThrow();
  });

  it('safeParseEvent 返回失败而不抛', () => {
    const result = safeParseEvent(ev(EVENT.ToolCalled, { id: 't1' }));
    expect(result.success).toBe(false);
  });

  it('safeParseEvent 接受合法事件', () => {
    const event = ev(EVENT.TextDelta, { id: 't1', delta: 'hi' });
    const result = safeParseEvent(event);
    expect(result.success).toBe(true);
    if (result.success) expect(result.data).toEqual(event);
  });

  it('17 种事件的 data 都能通过校验', () => {
    const samples = [
      ev(EVENT.TurnStarted, {}),
      ev(EVENT.TurnSucceeded, { finishReason: 'stop', usage: { totalTokens: 1 } }),
      ev(EVENT.TurnFailed, { code: 'upstream', message: '失败', retryable: false }),
      ev(EVENT.TurnInterrupted, {}),
      ev(EVENT.TextStarted, { id: 't1' }),
      ev(EVENT.TextDelta, { id: 't1', delta: 'hi' }),
      ev(EVENT.TextEnded, { id: 't1', text: 'hi' }),
      ev(EVENT.ReasoningStarted, { id: 'r1' }),
      ev(EVENT.ReasoningDelta, { id: 'r1', delta: '想' }),
      ev(EVENT.ReasoningEnded, { id: 'r1', text: '想' }),
      ev(EVENT.ToolStarted, { id: 'c1', toolName: 'read' }),
      ev(EVENT.ToolCalled, { id: 'c1', toolName: 'read', input: { path: 'a.ts' } }),
      ev(EVENT.ToolSucceeded, { id: 'c1', toolName: 'read', output: 'ok' }),
      ev(EVENT.ToolFailed, { id: 'c1', toolName: 'read', error: '失败', retryable: false }),
      ev(EVENT.StepStarted, { index: 0 }),
      ev(EVENT.StepEnded, { index: 0, usage: { totalTokens: 1 }, finishReason: 'stop' }),
      ev(EVENT.PermissionAsked, { id: 'p1', toolName: 'bash', input: { command: 'ls' } }),
    ];
    for (const event of samples) {
      expect(LaneEventSchema.safeParse(event).success, event.type).toBe(true);
    }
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
