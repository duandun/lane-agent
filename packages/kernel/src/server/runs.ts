import { experimental_createSteering } from 'ai';
import type { SteeringHolder } from '../agent';

type SteerResult = Awaited<ReturnType<SteeringHolder['current']['steer']>>;

export type Run = {
  /** startChat 的追问 holder；overflow 重试会更新 current。 */
  readonly steering: SteeringHolder;
  /** 本轮中止信号。 */
  readonly signal: AbortSignal;
  /** 把追问注入当前 generation；未送达的 outcome 由调用方处理。 */
  steer(text: string, requestID?: string): Promise<SteerResult>;
  /** 中止本轮；幂等。 */
  abort(): void;
  /** 结束并清掉运行位；幂等。 */
  end(): void;
};

export type RunRegistry = {
  /** 占住运行位；已有运行时返回 undefined。 */
  begin(id: string): Run | undefined;
  /** 取当前运行；没有返回 undefined。 */
  get(id: string): Run | undefined;
  /** 会话是否正在运行。 */
  active(id: string): boolean;
  /** 删除会话时清掉运行态；不中止。 */
  forget(id: string): void;
};

export type RunRegistryOptions = {
  /** 测试注入用；默认生成真实的 experimental steering。 */
  createSteering?: () => SteeringHolder;
};

/** per-session 运行态的唯一所有者；路由只通过 Run 操作。 */
export function createRunRegistry(options: RunRegistryOptions = {}): RunRegistry {
  const createSteering =
    options.createSteering ?? (() => ({ current: experimental_createSteering() }));
  const runs = new Map<string, Run>();

  function begin(id: string): Run | undefined {
    if (runs.has(id)) return undefined;
    const abort = new AbortController();
    const steering = createSteering();
    let active = true;
    const run: Run = {
      steering,
      signal: abort.signal,
      steer: (text, requestID) =>
        steering.current.steer(text, requestID ? { id: requestID } : undefined),
      abort: () => {
        if (active) abort.abort();
      },
      end: () => {
        if (!active) return;
        active = false;
        runs.delete(id);
      },
    };
    runs.set(id, run);
    return run;
  }

  return {
    begin,
    get: (id) => runs.get(id),
    active: (id) => runs.has(id),
    forget: (id) => {
      runs.delete(id);
    },
  };
}
