import { readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { mergePluginConfig } from '@lane/lane-plugin';

export type ModelConfig = {
  name?: string;
  modelID?: string;
  capabilities?: { input?: Array<'text' | 'image'> };
  limit?: { context?: number; output?: number };
  cost?: { input?: number; output?: number };
  reasoningEffort?: 'low' | 'medium' | 'high';
};

export type ProviderConfig = {
  name?: string;
  package?: string;
  npm?: string;
  env?: string[];
  settings?: { baseURL?: string; apiKey?: string };
  options?: { baseURL?: string; apiKey?: string };
  models?: Record<string, ModelConfig>;
};

export type AgentConfig = {
  name?: string;
  description?: string;
  system?: string;
  mode?: string;
  hidden?: boolean;
  model?: string | { providerID: string; model: string };
  /** 单轮最多模型 step 数；不配表示不限制。 */
  steps?: number;
};

/** 插件来源条目：声明本地模块，不承载配置。 */
export type PluginEntryConfig = {
  /** 可选诊断 id；插件 manifest 的 id 仍是权威。 */
  id?: string;
  /** 本地模块路径或包名；相对路径按声明它的 lane.json 目录解析。 */
  module: string;
  /** 渲染端 ESM 入口；后续视图插件使用。 */
  renderer?: string;
};

export type PluginsConfig = {
  entries?: PluginEntryConfig[];
  config?: Record<string, unknown>;
};

export type LaneConfig = {
  providers?: Record<string, ProviderConfig>;
  agents?: Record<string, AgentConfig>;
  instructions?: string[];
  model?: string;
  default_agent?: string;
  /** Exa 搜索的 API key；不配时官方 DeepSeek 模型走 DeepSeek Search API，其余走 Exa 免注册层。 */
  exaApiKey?: string;
  /** 插件来源与按插件 id 的配置，加载时按 manifest schema 校验。 */
  plugins?: PluginsConfig;
  /** 存储提供者 id；不配时使用内置 SQLite。 */
  storage?: string;
};

export type LoadedConfig = { config: LaneConfig; instructionPaths: string[] };

type Layer = { config: LaneConfig; dir: string };

function isObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

/** 读一层配置；文件不存在视为空，解析失败只记日志。 */
function readLayer(path: string): Layer | undefined {
  let raw: string;
  try {
    raw = readFileSync(path, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    console.error(`读取配置失败：${path}`, error instanceof Error ? error.message : error);
    return undefined;
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!isObject(parsed)) throw new Error('根节点不是对象');
    return { config: parsed as LaneConfig, dir: dirname(path) };
  } catch (error) {
    console.error(`解析配置失败：${path}`, error instanceof Error ? error.message : error);
    return undefined;
  }
}

/** 合并 providers，models 再按键深度合并。 */
export function mergeProviders(
  base: LaneConfig['providers'],
  extra: LaneConfig['providers']
): LaneConfig['providers'] {
  if (!base && !extra) return undefined;
  const out: NonNullable<LaneConfig['providers']> = { ...base };
  for (const [id, provider] of Object.entries(extra ?? {})) {
    out[id] = { ...(base?.[id] ?? {}), ...provider };
    const models = { ...(base?.[id]?.models ?? {}), ...(provider.models ?? {}) };
    if (Object.keys(models).length > 0) out[id].models = models;
  }
  return out;
}

export function mergeAgents(
  base: LaneConfig['agents'],
  extra: LaneConfig['agents']
): LaneConfig['agents'] {
  if (!base && !extra) return undefined;
  const out: NonNullable<LaneConfig['agents']> = { ...base };
  for (const [id, agent] of Object.entries(extra ?? {})) {
    out[id] = { ...(base?.[id] ?? {}), ...agent };
  }
  return out;
}

function isPathSpecifier(specifier: string): boolean {
  return (
    specifier.startsWith('.') || specifier.startsWith('/') || /^[A-Za-z]:[\\/]/.test(specifier)
  );
}

function resolveSpecifier(specifier: string, dir: string): string {
  return isPathSpecifier(specifier) ? resolve(dir, specifier) : specifier;
}

/** 相对模块路径按声明它的配置文件目录解析；包名保持原样。 */
function resolvePluginEntries(
  entries: PluginEntryConfig[] | undefined,
  dir: string
): PluginEntryConfig[] | undefined {
  if (!entries?.length) return undefined;
  return entries.map((entry) => ({
    ...entry,
    module: resolveSpecifier(entry.module, dir),
    ...(entry.renderer ? { renderer: resolveSpecifier(entry.renderer, dir) } : {}),
  }));
}

/** 合并插件条目与配置；entries 按 module 去重（后者覆盖），config 按插件 id 浅合并。 */
export function mergePluginsConfig(
  base: PluginsConfig | undefined,
  extra: PluginsConfig | undefined
): PluginsConfig | undefined {
  if (!base && !extra) return undefined;
  const entries = new Map<string, PluginEntryConfig>();
  for (const entry of [...(base?.entries ?? []), ...(extra?.entries ?? [])]) {
    entries.set(entry.module, entry);
  }
  const config = mergePluginConfig(base?.config, extra?.config);
  const out: PluginsConfig = {};
  if (entries.size > 0) out.entries = [...entries.values()];
  if (Object.keys(config).length > 0) out.config = config;
  return Object.keys(out).length > 0 ? out : undefined;
}

/**
 * 读取 global 与 project 两层 lane.json 并合并；project 覆盖标量与同名配置。
 * instructions 的相对路径按声明它的配置文件目录解析。
 */
export function loadLaneConfig(input: { globalPath: string; location: string }): LoadedConfig {
  const layers = [input.globalPath, join(input.location, '.lane', 'lane.json')]
    .map(readLayer)
    .filter((layer): layer is Layer => layer !== undefined);

  const config: LaneConfig = {};
  const instructionPaths: string[] = [];
  for (const layer of layers) {
    config.providers = mergeProviders(config.providers, layer.config.providers);
    config.agents = mergeAgents(config.agents, layer.config.agents);
    if (layer.config.model !== undefined) config.model = layer.config.model;
    if (layer.config.exaApiKey !== undefined) config.exaApiKey = layer.config.exaApiKey;
    if (layer.config.storage !== undefined) config.storage = layer.config.storage;
    const layerPlugins = layer.config.plugins;
    config.plugins = mergePluginsConfig(
      config.plugins,
      layerPlugins && {
        ...layerPlugins,
        entries: resolvePluginEntries(layerPlugins.entries, layer.dir),
      }
    );
    if (layer.config.default_agent !== undefined) {
      config.default_agent = layer.config.default_agent;
    }
    for (const file of layer.config.instructions ?? []) {
      const path = isAbsolute(file) ? file : resolve(layer.dir, file);
      if (!instructionPaths.includes(path)) instructionPaths.push(path);
    }
  }
  if (instructionPaths.length > 0) config.instructions = instructionPaths;
  return { config, instructionPaths };
}

/** 读取指令文件；缺失或不可读的跳过。 */
export async function readInstructions(paths: string[]): Promise<string[]> {
  const out: string[] = [];
  for (const path of paths) {
    try {
      out.push(await readFile(path, 'utf8'));
    } catch {
      // 指令文件是可选的，缺失不阻断。
    }
  }
  return out;
}
