import type { LaneStep } from '@lane/lane-protocol';

export type StepFinish = {
  stepNumber: number;
  finishReason?: unknown;
  usage?: {
    inputTokens?: number;
    outputTokens?: number;
    totalTokens?: number;
  };
};

export type StepMeter = {
  /** 传给 agent.stream 的 onStepStart。 */
  onStepStart(event: { stepNumber: number }): void;
  /** 传给 agent.stream 的 onStepFinish；按模型 cost 结算本步 tokens。 */
  onStepFinish(event: StepFinish): void;
  /** 流里第一个 text/reasoning delta 出现在哪一步。 */
  markFirstToken(streamStep: number): void;
  /** 本轮是否因 step 上限停止：达到上限且最后一步还在调工具。 */
  hitLimit(input: { maxSteps?: number; endedByTurn: boolean }): boolean;
  /** 消息 metadata 里的 steps（去掉按 stepNumber 留出的空洞）。 */
  snapshot(): LaneStep[];
};

function finishText(reason: unknown): string | undefined {
  if (typeof reason === 'string') return reason;
  if (reason && typeof reason === 'object' && 'unified' in reason) {
    const unified = (reason as { unified?: unknown }).unified;
    return typeof unified === 'string' ? unified : undefined;
  }
  return undefined;
}

/** 单轮 step 计量：开始/结束时间、tokens、cost、首 token 和上限判定都收在这里。 */
export function createStepMeter(options: {
  cost: { input: number; output: number };
  now?: () => number;
}): StepMeter {
  const now = options.now ?? Date.now;
  const steps: LaneStep[] = [];

  return {
    onStepStart({ stepNumber }) {
      steps[stepNumber] = {
        index: stepNumber,
        started: now(),
        tokens: { input: 0, output: 0, total: 0 },
        cost: 0,
      };
    },
    onStepFinish(step) {
      const tokens = {
        input: step.usage?.inputTokens ?? 0,
        output: step.usage?.outputTokens ?? 0,
        total: step.usage?.totalTokens ?? 0,
      };
      steps[step.stepNumber] = {
        ...(steps[step.stepNumber] ?? { index: step.stepNumber, started: now() }),
        ended: now(),
        finish: finishText(step.finishReason),
        tokens,
        cost:
          (tokens.input / 1_000_000) * options.cost.input +
          (tokens.output / 1_000_000) * options.cost.output,
      };
    },
    markFirstToken(streamStep) {
      const index = streamStep >= 0 ? streamStep : steps.length - 1;
      const step = steps[index];
      if (step && step.firstToken === undefined) step.firstToken = now();
    },
    hitLimit({ maxSteps, endedByTurn }) {
      return (
        !endedByTurn &&
        maxSteps !== undefined &&
        steps.length >= maxSteps &&
        steps[steps.length - 1]?.finish === 'tool-calls'
      );
    },
    snapshot: () => steps.filter(Boolean),
  };
}
