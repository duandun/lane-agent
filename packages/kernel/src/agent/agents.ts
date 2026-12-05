import type { AgentInfo, ModelRef } from '@lane/lane-protocol';
import type { AgentConfig, LaneConfig } from '../config';

export type ResolvedAgent = {
  info: AgentInfo;
  system?: string;
  model?: ModelRef;
  steps?: number;
};

function modelOf(value: AgentConfig['model']): ModelRef | undefined {
  if (!value) return undefined;
  if (typeof value === 'string') {
    const slash = value.indexOf('/');
    if (slash <= 0) return undefined;
    return { providerID: value.slice(0, slash), id: value.slice(slash + 1) };
  }
  return { providerID: value.providerID, id: value.model };
}

function available(agent: AgentConfig): boolean {
  return agent.mode !== 'subagent' && agent.hidden !== true;
}

function infoOf(id: string, agent: AgentConfig): AgentInfo {
  return {
    id,
    name: agent.name ?? id,
    ...(agent.description ? { description: agent.description } : {}),
    ...(modelOf(agent.model) ? { model: modelOf(agent.model) } : {}),
  };
}

export function listAgents(config: LaneConfig): AgentInfo[] {
  return Object.entries(config.agents ?? {})
    .filter(([, agent]) => available(agent))
    .map(([id, agent]) => infoOf(id, agent));
}

/** 解析角色；未指定时用 default_agent，未知或不可用返回 undefined。 */
export function resolveAgent(config: LaneConfig, id?: string): ResolvedAgent | undefined {
  let target = id ?? config.default_agent;
  if (!target && id === undefined) {
    target = Object.entries(config.agents ?? {}).find(([, agent]) => available(agent))?.[0];
  }
  if (!target) return undefined;
  const agent = config.agents?.[target];
  if (!agent || !available(agent)) return undefined;
  const steps = Number.isInteger(agent.steps) && (agent.steps ?? 0) > 0 ? agent.steps : undefined;
  return {
    info: infoOf(target, agent),
    ...(agent.system ? { system: agent.system } : {}),
    ...(modelOf(agent.model) ? { model: modelOf(agent.model) } : {}),
    ...(steps ? { steps } : {}),
  };
}
