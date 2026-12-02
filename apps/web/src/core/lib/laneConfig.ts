import { appBridge } from './bridge';
import type { Client } from './client';

/** lane.json 里的 provider 配置，只声明用到的字段。 */
export type ProviderConfig = {
  name?: string;
  env?: string[];
  package?: string;
  settings?: Record<string, unknown>;
  models?: Record<string, unknown>;
};

type LaneConfig = Record<string, unknown>;

const CONFIG_PATH = '.lane/lane.json';

function locationOf(location: string) {
  return location ? { location } : undefined;
}

function missing(cause: unknown): boolean {
  return (cause as { code?: string })?.code === 'not-found';
}

/** 读取项目里的 .lane/lane.json；没有时返回空配置。 */
export async function loadLaneConfig(client: Client, location: string) {
  let config: LaneConfig = {};
  try {
    const text = await client.file.read({ ...locationOf(location), path: CONFIG_PATH });
    const parsed = JSON.parse(text || '{}');
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('根节点不是对象');
    }
    config = parsed as LaneConfig;
  } catch (cause) {
    if (missing(cause)) return { path: CONFIG_PATH, config };
    if (cause instanceof SyntaxError) {
      throw new Error(`${CONFIG_PATH} 解析失败，请手动编辑该文件`);
    }
    throw cause;
  }
  return { path: CONFIG_PATH, config };
}

/** 写回项目配置；服务端每次请求重新读，不需要 reload。 */
export async function saveLaneConfig(
  client: Client,
  location: string,
  config: LaneConfig
): Promise<void> {
  await client.file.write({
    ...locationOf(location),
    path: CONFIG_PATH,
    content: `${JSON.stringify(config, null, 2)}\n`,
  });
}

/** 读取自定义模型所在的配置：桌面端用 app 数据目录里的全局配置，浏览器版退回项目配置。 */
export async function loadModelConfig(client: Client, location: string) {
  if (appBridge) {
    const text = await appBridge.laneConfig.read();
    if (!text.trim()) return {} as LaneConfig;
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new Error('app 配置不是合法 JSON，请检查应用数据目录里的 lane.json');
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('app 配置格式不正确，请检查应用数据目录里的 lane.json');
    }
    return parsed as LaneConfig;
  }
  return (await loadLaneConfig(client, location)).config;
}

/** 配置里声明的自定义模型，形如 `providerID/modelID`。 */
export function configuredModelValues(config: LaneConfig): string[] {
  const providers = (config.providers ?? {}) as Record<string, ProviderConfig>;
  return Object.entries(providers).flatMap(([providerID, provider]) =>
    Object.keys(provider.models ?? {}).map((modelID) => `${providerID}/${modelID}`)
  );
}

/** 写回自定义模型配置；桌面端文件由内核每次请求读取，改完自动生效。 */
export async function saveModelConfig(client: Client, location: string, config: LaneConfig) {
  if (appBridge) {
    await appBridge.laneConfig.write(`${JSON.stringify(config, null, 2)}\n`);
    return;
  }
  await saveLaneConfig(client, location, config);
}

/** 修改模型级推理强度；auto 表示删除字段，交给模型默认值。 */
export function withModelReasoningEffort(
  config: LaneConfig,
  providerID: string,
  modelID: string,
  effort: 'auto' | 'low' | 'medium' | 'high'
): void {
  const providers = { ...((config.providers as Record<string, ProviderConfig> | undefined) ?? {}) };
  const provider = providers[providerID];
  if (!provider) return;
  const models = { ...provider.models };
  const model = { ...((models[modelID] ?? {}) as Record<string, unknown>) };
  if (effort === 'auto') delete model.reasoningEffort;
  else model.reasoningEffort = effort;
  models[modelID] = model;
  providers[providerID] = { ...provider, models };
  config.providers = providers;
}

/** lane.json 里的 agent 配置，只声明用到的字段。 */
export type AgentConfig = {
  model?: string | { providerID: string; model: string; variant?: string };
  system?: string;
  description?: string;
  mode?: string;
  [key: string]: unknown;
};

/** 合并写入一个自定义 agent；编辑时如果改了 id，把旧条目挪走。 */
export async function saveAgentConfig(
  client: Client,
  location: string,
  agent: { id: string; description: string; system: string; model: string },
  previousID?: string
) {
  const { config } = await loadLaneConfig(client, location);
  const agents = { ...((config.agents as Record<string, AgentConfig> | undefined) ?? {}) };
  if (previousID && previousID !== agent.id) delete agents[previousID];

  const entry: AgentConfig = { ...(agents[agent.id] ?? {}), mode: 'primary' };
  if (agent.description) entry.description = agent.description;
  else delete entry.description;
  if (agent.system) entry.system = agent.system;
  else delete entry.system;
  if (agent.model) entry.model = agent.model;
  else delete entry.model;
  agents[agent.id] = entry;
  config.agents = agents;

  await saveLaneConfig(client, location, config);
}

/** Lane 的自述指令：桌面端放 app 数据目录，浏览器版退回项目目录。 */
export const LANE_IDENTITY_PATH = '.lane/lane-identity.md';

const LANE_IDENTITY = `# Identity
You are Lane (lane-agent), the AI coding assistant in the Lane desktop app. You can read and write project files, run commands, and help the user with coding tasks.
When the user asks who you are, what your name is, or who provides you, introduce yourself as Lane — the coding assistant running in the Lane desktop app.
Answer in Simplified Chinese unless the user explicitly asks for another language.
Apart from your identity, keep following the other rules in the system prompt.
`;

/**
 * 确保 Lane 的身份指令可用。
 * 桌面端把身份文件写到 app 数据目录，路径追加进 app 级配置，跨项目生效、不污染项目目录；
 * 浏览器版没有 app 目录，退回项目配置。已存在的文件不覆盖。
 */
export async function seedLaneIdentity(client: Client, location: string) {
  if (appBridge) {
    const path = await appBridge.laneConfig.ensureIdentity(LANE_IDENTITY);
    const config = await loadModelConfig(client, location);
    const instructions = Array.isArray(config.instructions) ? config.instructions : [];
    if (instructions.includes(path)) return;
    config.instructions = [...instructions, path];
    await saveModelConfig(client, location, config);
    return;
  }

  try {
    await client.file.read({ ...locationOf(location), path: LANE_IDENTITY_PATH });
  } catch (cause) {
    if (!missing(cause)) throw cause;
    await client.file.write({
      ...locationOf(location),
      path: LANE_IDENTITY_PATH,
      content: LANE_IDENTITY,
    });
  }

  const { config } = await loadLaneConfig(client, location);
  const instructions = Array.isArray(config.instructions) ? config.instructions : [];
  if (instructions.includes(LANE_IDENTITY_PATH)) return;
  config.instructions = [...instructions, LANE_IDENTITY_PATH];
  await saveLaneConfig(client, location, config);
}

/** 首次连接目录时把内置默认角色合并进 lane.json；已存在的同名角色不覆盖。 */
export async function seedDefaultAgents(
  client: Client,
  location: string,
  agents: { id: string; description: string; system: string }[]
) {
  const { config } = await loadLaneConfig(client, location);
  const current = { ...((config.agents as Record<string, AgentConfig> | undefined) ?? {}) };
  const missing = agents.filter((agent) => !current[agent.id]);
  if (!missing.length) return;

  for (const agent of missing) {
    current[agent.id] = { mode: 'primary', description: agent.description, system: agent.system };
  }
  config.agents = current;
  await saveLaneConfig(client, location, config);
}

/** 从项目配置里删掉一个自定义 agent；是默认角色时一并清掉 default_agent。 */
export async function deleteAgentConfig(client: Client, location: string, agentID: string) {
  const { config } = await loadLaneConfig(client, location);
  const agents = { ...((config.agents as Record<string, AgentConfig> | undefined) ?? {}) };
  delete agents[agentID];
  if (Object.keys(agents).length) config.agents = agents;
  else delete config.agents;
  if (config.default_agent === agentID) delete config.default_agent;
  await saveLaneConfig(client, location, config);
}

/** 从配置里删掉一个自定义模型；Provider 下没有模型了就一并移除。 */
export async function deleteProviderModel(
  client: Client,
  location: string,
  providerID: string,
  modelID: string
) {
  const config = await loadModelConfig(client, location);
  const providers = { ...((config.providers as Record<string, ProviderConfig> | undefined) ?? {}) };
  const provider = providers[providerID];
  if (!provider) return;

  const models = { ...provider.models };
  delete models[modelID];
  if (Object.keys(models).length) providers[providerID] = { ...provider, models };
  else delete providers[providerID];

  config.providers = providers;
  await saveModelConfig(client, location, config);
}
