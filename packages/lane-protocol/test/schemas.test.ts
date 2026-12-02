import { describe, expect, it } from 'vitest';
import {
  AgentInfoSchema,
  LaneErrorSchema,
  LaneFormAnswerSchema,
  LaneFormSchema,
  LaneModelInfoSchema,
  LaneStepSchema,
  ModelRefSchema,
  SessionInfoSchema,
  SkillInfoSchema,
  uiMessageSchema,
} from '@lane/lane-protocol';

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

describe('M3 DTO', () => {
  it('解析模型/角色/技能', () => {
    expect(ModelRefSchema.parse({ providerID: 'p', id: 'm' })).toEqual({
      providerID: 'p',
      id: 'm',
    });
    expect(
      LaneModelInfoSchema.parse({
        id: 'm',
        name: 'M',
        provider: 'p',
        capabilities: { input: ['text'] },
        limit: { context: 1, output: 1 },
        cost: { input: 0, output: 0 },
      }).id
    ).toBe('m');
    expect(AgentInfoSchema.parse({ id: 'a', name: 'A' }).id).toBe('a');
    expect(SkillInfoSchema.parse({ id: 's', name: 'S', description: '' }).id).toBe('s');
  });

  it('解析 step 与表单，非法字段被拒绝', () => {
    expect(
      LaneStepSchema.parse({
        index: 0,
        started: 1,
        tokens: { input: 1, output: 2, total: 3 },
        cost: 0,
      }).index
    ).toBe(0);
    const form = {
      id: 'f',
      sessionID: 's',
      title: '问题',
      fields: [{ key: 'q0', type: 'string', custom: true }],
    };
    expect(LaneFormSchema.parse(form).fields[0].key).toBe('q0');
    expect(LaneFormAnswerSchema.parse({ formID: 'f', answer: { q0: 'x' } }).formID).toBe('f');
    expect(() =>
      LaneFormSchema.parse({ ...form, fields: [{ key: 'q0', type: 'nope' }] })
    ).toThrow();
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
