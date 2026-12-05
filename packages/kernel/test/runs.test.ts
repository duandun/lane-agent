import { describe, expect, it } from 'vitest';
import { createRunRegistry } from '../src/server/runs';

describe('RunRegistry', () => {
  it('begin 占位，重复 begin 返回 undefined，end 幂等', () => {
    const runs = createRunRegistry();
    const run = runs.begin('s1');
    expect(run).toBeDefined();
    expect(runs.begin('s1')).toBeUndefined();
    expect(runs.active('s1')).toBe(true);

    run!.end();
    run!.end();
    expect(runs.active('s1')).toBe(false);
    expect(runs.get('s1')).toBeUndefined();
    expect(runs.begin('s1')).toBeDefined();
  });

  it('abort 触发 signal，end 后清掉运行位', () => {
    const runs = createRunRegistry();
    const run = runs.begin('s1')!;
    expect(run.signal.aborted).toBe(false);
    run.abort();
    expect(run.signal.aborted).toBe(true);
    run.end();
    expect(runs.active('s1')).toBe(false);
  });

  it('forget 清掉运行位', () => {
    const runs = createRunRegistry();
    runs.begin('s1');
    runs.forget('s1');
    expect(runs.active('s1')).toBe(false);
    expect(runs.get('s1')).toBeUndefined();
  });

  it('steer 委托给当前 steering，并透传请求 id', async () => {
    const calls: Array<{ text: string; opts: unknown }> = [];
    const runs = createRunRegistry({
      createSteering: () => ({
        current: {
          steer: async (text: string, opts: unknown) => {
            calls.push({ text, opts });
            return { type: 'delivered' };
          },
        } as never,
      }),
    });
    const run = runs.begin('s1')!;
    await expect(run.steer('hi', 'req-1')).resolves.toEqual({ type: 'delivered' });
    expect(calls).toEqual([{ text: 'hi', opts: { id: 'req-1' } }]);
    run.end();
  });
});
