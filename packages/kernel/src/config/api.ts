import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import type { AgentWrite, LaneErrorBody, ModelPatch, ModelWrite } from '@lane/lane-protocol';
import { mergeAgents, mergeProviders, type LaneConfig } from './index';
import { DEFAULT_AGENTS, LANE_IDENTITY } from '../agent/defaults';

type JsonObject = Record<string, unknown>;

/** 配置读写的业务错误，路由据此返回对应状态码而不是统一 500。 */
export class ConfigApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: LaneErrorBody['code'],
    message: string
  ) {
    super(message);
    this.name = 'ConfigApiError';
  }
}

function isObject(value: unknown): value is JsonObject {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

/** 读一层配置；文件不存在视为空，损坏或根节点非对象抛错，绝不返回半截数据。 */
function readLayer(path: string): JsonObject {
  let raw: string;
  try {
    raw = readFileSync(path, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {};
    throw error;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    // 不回传绝对路径，避免把本机目录结构泄露给客户端。
    throw new ConfigApiError(500, 'internal', '配置解析失败');
  }
  if (!isObject(parsed)) throw new ConfigApiError(500, 'internal', '配置解析失败');
  return parsed;
}

/** 临时文件 + rename，崩溃时不会留下被截断的配置。 */
function writeAtomic(path: string, value: JsonObject): void {
  mkdirSync(dirname(path), { recursive: true });
  const temp = `${path}.tmp`;
  writeFileSync(temp, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
  // 临时文件 + rename 会换 inode，写入前沿用原文件权限。
  if (existsSync(path)) chmodSync(temp, statSync(path).mode);
  renameSync(temp, path);
}

/** 写入用深合并：对象递归，数组/标量替换，null 删除字段。 */
function mergeWrite(base: JsonObject, patch: JsonObject): JsonObject {
  const out = { ...base };
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) continue;
    if (value === null) {
      delete out[key];
    } else if (isObject(value) && isObject(out[key])) {
      out[key] = mergeWrite(out[key], value);
    } else {
      out[key] = value;
    }
  }
  return out;
}

function providersOf(config: JsonObject): JsonObject {
  return isObject(config.providers) ? config.providers : {};
}

/** 模型写入共用路径：读全局层、合并、原子写回；patch 要求条目已存在。 */
function upsertModel(
  configPath: string,
  providerID: string,
  modelID: string,
  input: ModelWrite | ModelPatch,
  requireExisting: boolean
): void {
  const pkg = input.provider?.package;
  if (pkg !== undefined && pkg !== '' && pkg !== 'openai-compatible') {
    throw new ConfigApiError(400, 'invalid-request', 'package 只支持 openai-compatible');
  }

  const config = readLayer(configPath);
  const providers = providersOf(config);
  const provider = isObject(providers[providerID]) ? providers[providerID] : {};
  const models = isObject(provider.models) ? { ...provider.models } : {};

  // 改名时以旧条目为合并底，未显式覆盖的模型字段随新 id 保留。
  let renamedFrom: JsonObject | undefined;
  if ('previousModelID' in input && input.previousModelID && input.previousModelID !== modelID) {
    const previous = models[input.previousModelID];
    if (isObject(previous)) renamedFrom = previous;
    delete models[input.previousModelID];
  }
  if (requireExisting && !isObject(models[modelID])) {
    throw new ConfigApiError(400, 'invalid-request', '模型不存在');
  }

  const existing = isObject(models[modelID]) ? models[modelID] : (renamedFrom ?? {});
  models[modelID] = mergeWrite(existing, input.model ?? {});
  providers[providerID] = { ...mergeWrite(provider, input.provider ?? {}), models };
  config.providers = providers;
  writeAtomic(configPath, config);
}

/** 读取全局与项目两层原始配置，以及按 loadLaneConfig 规则（providers/agents 深合并）的有效配置。 */
export function readConfigLayers(
  configPath: string,
  location: string
): { global: JsonObject; project: JsonObject; merged: JsonObject } {
  const global = readLayer(configPath);
  const project = readLayer(join(location, '.lane', 'lane.json'));
  const merged: JsonObject = { ...global, ...project };

  // instructions 与运行时 loadLaneConfig 一致按层拼接，不能被子层整体覆盖。
  const instructions = [
    ...(Array.isArray(global.instructions) ? global.instructions : []),
    ...(Array.isArray(project.instructions) ? project.instructions : []),
  ];
  const unique = instructions.filter((item, index) => instructions.indexOf(item) === index);
  if (unique.length > 0) merged.instructions = unique;

  const providers = mergeProviders(
    isObject(global.providers) ? (global.providers as LaneConfig['providers']) : undefined,
    isObject(project.providers) ? (project.providers as LaneConfig['providers']) : undefined
  );
  if (providers) merged.providers = providers;
  const agents = mergeAgents(
    isObject(global.agents) ? (global.agents as LaneConfig['agents']) : undefined,
    isObject(project.agents) ? (project.agents as LaneConfig['agents']) : undefined
  );
  if (agents) merged.agents = agents;

  return { global, project, merged };
}

/** 新增/更新全局层的自定义模型；previousModelID 用于改名。 */
export function writeModel(
  configPath: string,
  providerID: string,
  modelID: string,
  input: ModelWrite
): void {
  upsertModel(configPath, providerID, modelID, input, false);
}

/** 更新已存在的模型；合并规则与 writeModel 相同。 */
export function patchModel(
  configPath: string,
  providerID: string,
  modelID: string,
  input: ModelPatch
): void {
  upsertModel(configPath, providerID, modelID, input, true);
}

/** 删除自定义模型；provider 没有剩余模型时一并删除。 */
export function deleteModel(configPath: string, providerID: string, modelID: string): void {
  const config = readLayer(configPath);
  const providers = providersOf(config);
  const provider = providers[providerID];
  if (!isObject(provider) || !isObject(provider.models)) return;

  const models = { ...provider.models };
  delete models[modelID];
  if (Object.keys(models).length === 0) {
    delete providers[providerID];
  } else {
    providers[providerID] = { ...provider, models };
  }
  config.providers = providers;
  writeAtomic(configPath, config);
}

const AGENT_FIELDS = ['description', 'system', 'model'] as const;

/** 项目层角色写入：previousID 改名，null 删除字段，未提供字段保留。 */
export function writeAgent(location: string, id: string, input: AgentWrite): void {
  const path = join(location, '.lane', 'lane.json');
  const config = readLayer(path);
  const agents = isObject(config.agents) ? { ...config.agents } : {};
  if (input.previousID && input.previousID !== id) delete agents[input.previousID];

  const entry: JsonObject = { ...(isObject(agents[id]) ? agents[id] : {}), mode: 'primary' };
  for (const field of AGENT_FIELDS) {
    const value = input[field];
    if (value === undefined) continue;
    if (value === null) delete entry[field];
    else entry[field] = value;
  }
  agents[id] = entry;
  config.agents = agents;
  writeAtomic(path, config);
}

/** 删除项目角色；default_agent 指向它时一并清除。 */
export function deleteAgent(location: string, id: string): void {
  const path = join(location, '.lane', 'lane.json');
  const config = readLayer(path);
  const agents = isObject(config.agents) ? { ...config.agents } : {};
  delete agents[id];
  if (Object.keys(agents).length > 0) config.agents = agents;
  else delete config.agents;
  if (config.default_agent === id) delete config.default_agent;
  writeAtomic(path, config);
}

/** 项目层只补缺失的内置角色，返回写入数量。 */
export function seedAgents(location: string): number {
  const path = join(location, '.lane', 'lane.json');
  const config = readLayer(path);
  const agents = isObject(config.agents) ? { ...config.agents } : {};
  const missing = DEFAULT_AGENTS.filter((agent) => !isObject(agents[agent.id]));
  if (missing.length === 0) return 0;

  for (const agent of missing) {
    agents[agent.id] = { mode: 'primary', description: agent.description, system: agent.system };
  }
  config.agents = agents;
  writeAtomic(path, config);
  return missing.length;
}

/** 身份文件放全局配置同目录；已存在不覆盖，instructions 只追加一次绝对路径。 */
export function ensureIdentity(configPath: string): string {
  const identityPath = join(dirname(configPath), 'lane-identity.md');
  if (!existsSync(identityPath)) {
    mkdirSync(dirname(identityPath), { recursive: true });
    writeFileSync(identityPath, LANE_IDENTITY, 'utf8');
  }

  const config = readLayer(configPath);
  const instructions = Array.isArray(config.instructions) ? config.instructions : [];
  if (!instructions.includes(identityPath)) {
    config.instructions = [...instructions, identityPath];
    writeAtomic(configPath, config);
  }
  return identityPath;
}
