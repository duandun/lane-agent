import { describe, expect, it } from 'vitest';
import type { LaneMessage } from '@lane/lane-protocol';
import { bootAction, displayModel } from '@core/lib/sessionBootstrap';

describe('bootAction', () => {
  it('优先打开 pending 指定的会话', () => {
    expect(bootAction({ sessionID: 's2' })).toEqual({ kind: 'open', sessionID: 's2' });
  });

  it('pending.create 时新建，没有 pending 才打开最近会话', () => {
    expect(bootAction({ create: true })).toEqual({ kind: 'create' });
    expect(bootAction(null)).toEqual({ kind: 'latest' });
  });
});

describe('displayModel', () => {
  const assistant: LaneMessage = {
    id: 'a',
    role: 'assistant',
    metadata: { created: 1, model: { providerID: 'p', id: 'm' } },
    parts: [{ type: 'text', text: 'x' }],
  };

  it('用户没显式选模型时，用最近一次 assistant 的实际模型显示', () => {
    expect(displayModel(null, [assistant])).toEqual({ providerID: 'p', id: 'm' });
  });

  it('显式选择优先', () => {
    expect(displayModel({ providerID: 'x', id: 'y' }, [assistant])).toEqual({
      providerID: 'x',
      id: 'y',
    });
  });
});
