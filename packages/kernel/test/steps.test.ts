import { describe, expect, it } from 'vitest';
import { createStepMeter } from '../src/agent/steps';

describe('createStepMeter', () => {
  it('按 step 结算 tokens/cost、finish 和 firstToken', () => {
    let clock = 100;
    const meter = createStepMeter({ cost: { input: 1, output: 2 }, now: () => clock++ });

    meter.onStepStart({ stepNumber: 0 });
    meter.onStepFinish({
      stepNumber: 0,
      finishReason: 'tool-calls',
      usage: { inputTokens: 2, outputTokens: 3, totalTokens: 5 },
    });
    meter.onStepStart({ stepNumber: 1 });
    meter.markFirstToken(1);
    meter.onStepFinish({
      stepNumber: 1,
      finishReason: { unified: 'stop', raw: 'stop' },
      usage: { inputTokens: 1_000_000, outputTokens: 0 },
    });

    const steps = meter.snapshot();
    expect(steps).toHaveLength(2);
    expect(steps[0]).toMatchObject({
      index: 0,
      finish: 'tool-calls',
      tokens: { input: 2, output: 3, total: 5 },
    });
    expect(steps[0].cost).toBeCloseTo(2 / 1e6 + (3 / 1e6) * 2);
    expect(steps[0].firstToken).toBeUndefined();
    expect(steps[1].firstToken).toBeTypeOf('number');
    expect(steps[1].finish).toBe('stop');
    expect(steps[1].cost).toBeCloseTo(1);
  });

  it('上限判定要求达到上限且最后一步仍在调工具', () => {
    const meter = createStepMeter({ cost: { input: 0, output: 0 } });
    meter.onStepStart({ stepNumber: 0 });
    meter.onStepFinish({ stepNumber: 0, finishReason: 'tool-calls' });

    expect(meter.hitLimit({ maxSteps: 1, endedByTurn: false })).toBe(true);
    expect(meter.hitLimit({ maxSteps: 1, endedByTurn: true })).toBe(false);
    expect(meter.hitLimit({ maxSteps: undefined, endedByTurn: false })).toBe(false);

    meter.onStepStart({ stepNumber: 1 });
    meter.onStepFinish({ stepNumber: 1, finishReason: 'stop' });
    expect(meter.hitLimit({ maxSteps: 1, endedByTurn: false })).toBe(false);
  });

  it('流里缺 start-step 时 firstToken 记到最后一步', () => {
    const meter = createStepMeter({ cost: { input: 0, output: 0 } });
    meter.onStepStart({ stepNumber: 0 });
    meter.markFirstToken(-1);
    expect(meter.snapshot()[0].firstToken).toBeTypeOf('number');
  });
});
