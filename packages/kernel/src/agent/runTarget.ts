import type { LanguageModel } from 'ai';
import type { LaneErrorBody, ModelRef } from '@lane/lane-protocol';
import type { LaneConfig } from '../config';
import { resolveAgent, type ResolvedAgent } from './agents';
import { selectRunModel, type ModelEntry, type ModelResolver } from './models';

export type ChatSetupFailure = {
  status: number;
  code: LaneErrorBody['code'];
  message: string;
  retryable: boolean;
};

export type RunTargetInput = {
  config: LaneConfig;
  agentID?: string;
  modelRef?: ModelRef;
  resolveModel?: ModelResolver;
  dev?: boolean;
};

export type RunTarget =
  | { ok: true; agent: ResolvedAgent | undefined; entry: ModelEntry; model: LanguageModel }
  | { ok: false; failure: ChatSetupFailure };

/** 角色 + 模型的唯一解析入口；chat 与 generate 共用同一套失败词汇。 */
export function resolveRunTarget(input: RunTargetInput): RunTarget {
  const agent = resolveAgent(input.config, input.agentID);
  if (input.agentID && !agent) {
    return {
      ok: false,
      failure: { status: 400, code: 'invalid-request', message: '角色不存在', retryable: false },
    };
  }

  const selected = selectRunModel({
    config: input.config,
    agent,
    modelRef: input.modelRef,
    resolveModel: input.resolveModel,
    dev: input.dev,
  });
  if (!selected.ok) {
    if (selected.reason === 'model-not-found') {
      return {
        ok: false,
        failure: { status: 400, code: 'invalid-request', message: '模型不存在', retryable: false },
      };
    }
    if (selected.reason === 'model-unavailable') {
      return {
        ok: false,
        failure: { status: 400, code: 'invalid-request', message: '模型不可用', retryable: false },
      };
    }
    return {
      ok: false,
      failure: { status: 500, code: 'internal', message: '没有可用模型', retryable: false },
    };
  }

  return { ok: true, agent, entry: selected.entry, model: selected.model };
}
