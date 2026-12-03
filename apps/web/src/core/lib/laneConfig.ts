import type { AgentInfo, AgentTemplate } from '@lane/lane-protocol';
import type { Client } from './client';

function locationOf(location: string) {
  return location ? { location } : undefined;
}

/**
 * 合并服务端角色与内核模板：播种出来的角色没有 name（服务端回 id），
 * 用模板名兜底显示；模板里有但服务端还没有的角色也列出来，选中时再补写。
 */
export function mergeAgentTemplates(agents: AgentInfo[], templates: AgentTemplate[]): AgentInfo[] {
  const templatesByID = new Map(templates.map((template) => [template.id, template]));
  const merged = agents.map((agent) => {
    const template = templatesByID.get(agent.id);
    return template
      ? { ...agent, name: template.name, description: agent.description ?? template.description }
      : agent;
  });
  const known = new Set(agents.map((agent) => agent.id));
  return [...merged, ...templates.filter((template) => !known.has(template.id))];
}

/** 确保 Lane 的身份指令可用；内核把身份文件写进全局配置同目录，跨项目生效。 */
export async function seedLaneIdentity(client: Client) {
  await client.config.ensureIdentity();
}

/** 首次连接目录时让内核补齐内置默认角色；已存在的同名角色不覆盖。 */
export async function seedDefaultAgents(client: Client, location: string) {
  await client.config.seedAgents(locationOf(location));
}

/** 合并写入一个自定义 agent；编辑时如果改了 id，把旧条目挪走。 */
export async function saveAgentConfig(
  client: Client,
  location: string,
  agent: { id: string; description: string; system: string; model: string },
  previousID?: string
) {
  await client.config.putAgent({
    ...locationOf(location),
    id: agent.id,
    previousID: previousID && previousID !== agent.id ? previousID : undefined,
    description: agent.description || null,
    system: agent.system || null,
    model: agent.model || null,
  });
}

/** 从项目配置里删掉一个自定义 agent；是默认角色时内核一并清掉 default_agent。 */
export async function deleteAgentConfig(client: Client, location: string, agentID: string) {
  await client.config.deleteAgent({ ...locationOf(location), id: agentID });
}
