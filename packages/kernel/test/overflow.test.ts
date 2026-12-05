import { describe, expect, it, vi } from 'vitest';
import type { Experimental_Steering } from 'ai';
import type { LaneMessage } from '@lane/lane-protocol';
import { runWithOverflowRetry } from '../src/agent/overflow';

type Chunk = { type: string };

function streamOf(chunks: Chunk[], onCancel?: () => void): ReadableStream<Chunk> {
  let index = 0;
  return new ReadableStream<Chunk>({
    pull(controller) {
      if (index < chunks.length) controller.enqueue(chunks[index++]);
      else controller.close();
    },
    cancel() {
      onCancel?.();
    },
  });
}

async function readAll<T>(stream: ReadableStream<T>): Promise<T[]> {
  const reader = stream.getReader();
  const out: T[] = [];
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    out.push(value);
  }
  return out;
}

const steer = {} as Experimental_Steering;
const history = [] as LaneMessage[];
const compacted = [{ id: 'c1', role: 'system', parts: [] }] as LaneMessage[];

describe('runWithOverflowRetry', () => {
  it('error-first 触发一次压缩并换 steering 重跑', async () => {
    const first = { stream: streamOf([{ type: 'start' }, { type: 'error' }]) };
    const second = { stream: streamOf([{ type: 'text-delta' }]) };
    const startRun = vi.fn(async () => (startRun.mock.calls.length === 1 ? first : second));
    const compact = vi.fn(async () => ({ messages: compacted, before: 10, after: 2 }));
    const onRetry = vi.fn();
    const steering = { current: steer };

    const result = await runWithOverflowRetry({
      history,
      steering,
      startRun,
      compact,
      isOverflow: () => true,
      onRetry,
    });

    expect(startRun).toHaveBeenCalledTimes(2);
    expect(compact).toHaveBeenCalledOnce();
    expect(compact).toHaveBeenCalledWith(history);
    expect(result.run).toBe(second);
    expect(result.history).toBe(compacted);
    expect(result.compaction).toEqual({ reason: 'overflow', before: 10, after: 2 });
    expect(onRetry).toHaveBeenCalledOnce();
    expect(steering.current).not.toBe(steer);
  });

  it('内容先行时把探测过的 chunk 按顺序接回去', async () => {
    const chunks = [{ type: 'start' }, { type: 'text-delta' }, { type: 'finish' }];
    const compact = vi.fn();
    const result = await runWithOverflowRetry({
      history,
      steering: { current: steer },
      startRun: async () => ({ stream: streamOf(chunks) }),
      compact,
      isOverflow: () => true,
    });

    expect(compact).not.toHaveBeenCalled();
    expect(await readAll(result.run.stream)).toEqual(chunks);
  });

  it('只有 start / start-step 时完整转发后关闭', async () => {
    const chunks = [{ type: 'start' }, { type: 'start-step' }];
    const result = await runWithOverflowRetry({
      history,
      steering: { current: steer },
      startRun: async () => ({ stream: streamOf(chunks) }),
      compact: vi.fn(),
      isOverflow: () => false,
    });

    expect(await readAll(result.run.stream)).toEqual(chunks);
  });

  it('error chunk 但 not overflow 时原样转发', async () => {
    const chunks = [{ type: 'error' }];
    const compact = vi.fn();
    const result = await runWithOverflowRetry({
      history,
      steering: { current: steer },
      startRun: async () => ({ stream: streamOf(chunks) }),
      compact,
      isOverflow: () => false,
    });

    expect(compact).not.toHaveBeenCalled();
    expect(await readAll(result.run.stream)).toEqual(chunks);
  });
});
