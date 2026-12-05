import { experimental_createSteering, type Experimental_Steering } from 'ai';
import type { LaneMessage } from '@lane/lane-protocol';

export type CompactionInfo = {
  reason: 'auto' | 'overflow';
  before: number;
  after: number;
};

type SteeringHolder = { current: Experimental_Steering };

type RetryRun<TChunk> = { stream: ReadableStream<TChunk> };

export type RunWithOverflowRetryInput<TChunk, TRun extends RetryRun<TChunk>> = {
  history: LaneMessage[];
  compaction?: CompactionInfo;
  steering: SteeringHolder;
  startRun: (
    history: LaneMessage[],
    compaction: CompactionInfo | undefined,
    steering: Experimental_Steering
  ) => Promise<TRun>;
  compact: (
    history: LaneMessage[]
  ) => Promise<{ messages: LaneMessage[]; before: number; after: number }>;
  /** error chunk 里的文案已脱敏，真实原因由调用方从 onError 记录判断。 */
  isOverflow: () => boolean;
  onRetry?: () => void;
};

/**
 * 探测首轮流的前缀：模型还没输出内容就报 overflow 时，压缩历史并换新的 steering 重跑；
 * 否则把探测时读走的 chunk 接回去，继续转发剩余流。
 */
export async function runWithOverflowRetry<TChunk, TRun extends RetryRun<TChunk>>(
  input: RunWithOverflowRetryInput<TChunk, TRun>
): Promise<{ run: TRun; history: LaneMessage[]; compaction?: CompactionInfo }> {
  let history = input.history;
  let compaction = input.compaction;
  let run = await input.startRun(history, compaction, input.steering.current);

  const reader = run.stream.getReader();
  const buffered: TChunk[] = [];
  let overflow = false;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    // 正常路径要把已读的 chunk 拼回去，不能丢开头。
    buffered.push(value);
    const type = (value as { type?: string }).type;
    if (type === 'error' && input.isOverflow()) {
      overflow = true;
      break;
    }
    // start / start-step 只是元数据；出现真实内容说明本轮正常，停止探测。
    if (type !== 'start' && type !== 'start-step') break;
  }

  if (overflow) {
    // 已缓冲的 start 直接丢弃，压缩后重新跑一轮。
    await reader.cancel();
    const result = await input.compact(history);
    history = result.messages;
    compaction = { reason: 'overflow', before: result.before, after: result.after };
    input.onRetry?.();
    // Steering 对象只能用于一次 generation；重试必须换新的，服务端同步更新 holder。
    input.steering.current = experimental_createSteering();
    run = await input.startRun(history, compaction, input.steering.current);
  } else {
    // 把探测时读走的 chunk 接回前面，再继续转发剩余流，客户端仍能实时收到完整流。
    const prefixed = new ReadableStream<TChunk>({
      async start(controller) {
        for (const chunk of buffered) controller.enqueue(chunk);
        try {
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            controller.enqueue(value);
          }
          controller.close();
        } catch (error) {
          controller.error(error);
        }
      },
    });
    run = { ...run, stream: prefixed } as TRun;
  }

  return { run, history, compaction };
}
