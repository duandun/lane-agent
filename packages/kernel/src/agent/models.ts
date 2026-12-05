import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import { createProviderRegistry, wrapLanguageModel, type LanguageModel } from 'ai';
import type { ModelAdapter } from '@lane/lane-plugin';
import type { LaneModelInfo, ModelRef } from '@lane/lane-protocol';
import type { LaneConfig, ModelConfig, ProviderConfig } from '../config';
import { devToolsMiddleware } from '@ai-sdk/devtools';

/** 模型目录条目；`upstreamID` 是真正传给供应商的 id。 */
export type ModelEntry = {
  info: LaneModelInfo;
  /** provider 的 package/npm；adapter 用它判断是否支持。 */
  package?: string;
  baseURL?: string;
  apiKey?: string;
  upstreamID: string;
};

/** 插件/适配器提供的模型解析；返回 undefined 表示当前没有可用适配器。 */
export type ModelResolver = (
  entry: ModelEntry,
  options: { dev?: boolean }
) => LanguageModel | undefined;

/** 内核侧模型适配器；目录包含全部 provider，adapter 用 supports 过滤。 */
export type KernelModelAdapter = ModelAdapter<ModelEntry, LanguageModel>;

/** 内置 OpenAI 兼容适配器：只接受 openai-compatible 且有凭据的目录条目。 */
export const openAICompatibleModelAdapter: KernelModelAdapter = {
  id: 'openai-compatible',
  supports: (entry) =>
    isOpenAICompatiblePackage(entry.package) && !!entry.baseURL && !!entry.apiKey,
  create: (entry, { dev }) => {
    if (!entry.baseURL || !entry.apiKey) return undefined;
    return createLanguageModel({ ...entry, baseURL: entry.baseURL, apiKey: entry.apiKey }, dev);
  },
};

/** 静态元数据表：只补 name/capabilities/limit/cost，不决定模型是否存在。 */
const MODELS: LaneModelInfo[] = [
  model('openai', 'gpt-4.1', 'GPT-4.1', true, 1_000_000),
  model('openai', 'gpt-4.1-mini', 'GPT-4.1 mini', true, 1_000_000),
  model('openai', 'o4-mini', 'o4-mini', true),
  model('deepseek', 'deepseek-chat', 'DeepSeek Chat', false, 128_000),
  model('deepseek', 'deepseek-reasoner', 'DeepSeek Reasoner', false, 128_000),
  model('dashscope', 'qwen3-coder-plus', 'Qwen3 Coder Plus', false, 256_000),
  model('dashscope', 'qwen3-max', 'Qwen3 Max', false, 256_000),
  model('zhipu', 'glm-4.6', 'GLM-4.6', false, 200_000),
  model('zhipu', 'glm-4.5-air', 'GLM-4.5 Air', false, 128_000),
  model('moonshot', 'kimi-k2-0905-preview', 'Kimi K2', false, 256_000),
  model('local', 'openai-compatible', '本地 OpenAI 兼容模型', false, 200_000),
];

function model(
  provider: string,
  id: string,
  name: string,
  image = false,
  context = 200_000
): LaneModelInfo {
  return {
    id,
    name,
    provider,
    capabilities: { input: image ? ['text', 'image'] : ['text'] },
    limit: { context, output: Math.floor(context / 4) },
    cost: { input: 0, output: 0 },
  };
}

const STATIC = new Map(MODELS.map((item) => [item.id, item]));

function isOpenAICompatiblePackage(pkg: string | undefined): boolean {
  return !pkg || pkg.includes('openai-compatible');
}

function apiKeyOf(provider: ProviderConfig): string | undefined {
  return (
    provider.settings?.apiKey ??
    provider.options?.apiKey ??
    provider.env?.map((name) => process.env[name]).find((value) => !!value)
  );
}

function baseURLOf(provider: ProviderConfig): string | undefined {
  return provider.settings?.baseURL ?? provider.options?.baseURL;
}

function inputOf(model: ModelConfig, fallback?: LaneModelInfo): Array<'text' | 'image'> {
  const input = (model.capabilities?.input ?? fallback?.capabilities.input ?? ['text']).filter(
    (item): item is 'text' | 'image' => item === 'text' || item === 'image'
  );
  return input.length > 0 ? input : ['text'];
}

function infoOf(providerID: string, modelID: string, config: ModelConfig): LaneModelInfo {
  const upstreamID = config.modelID ?? modelID;
  const fallback = STATIC.get(modelID) ?? STATIC.get(upstreamID);
  return {
    id: modelID,
    name: config.name ?? fallback?.name ?? modelID,
    provider: providerID,
    capabilities: { input: inputOf(config, fallback) },
    limit: {
      context: config.limit?.context ?? fallback?.limit.context ?? 200_000,
      output: config.limit?.output ?? fallback?.limit.output ?? 50_000,
    },
    cost: {
      input: config.cost?.input ?? fallback?.cost.input ?? 0,
      output: config.cost?.output ?? fallback?.cost.output ?? 0,
    },
    ...(config.reasoningEffort ? { reasoningEffort: config.reasoningEffort } : {}),
  };
}

/** 从 lane.json 的 providers 构建模型目录；是否可用由 adapter.supports 决定。 */
export function catalog(config: LaneConfig): ModelEntry[] {
  const entries: ModelEntry[] = [];
  for (const [providerID, provider] of Object.entries(config.providers ?? {})) {
    const pkg = provider.package ?? provider.npm;
    const baseURL = baseURLOf(provider);
    const apiKey = apiKeyOf(provider);
    for (const [modelID, model] of Object.entries(provider.models ?? {})) {
      entries.push({
        info: infoOf(providerID, modelID, model),
        ...(pkg ? { package: pkg } : {}),
        ...(baseURL ? { baseURL } : {}),
        ...(apiKey ? { apiKey } : {}),
        upstreamID: model.modelID ?? modelID,
      });
    }
  }
  return entries;
}

/** 只保留 adapter 声明支持的条目；没有 supports 时原样返回。 */
export function supportedEntries(
  entries: ModelEntry[],
  supports?: (entry: ModelEntry) => boolean
): ModelEntry[] {
  return supports ? entries.filter((entry) => supports(entry)) : entries;
}

function parseRef(value: string | undefined): ModelRef | undefined {
  if (!value) return undefined;
  const slash = value.indexOf('/');
  if (slash <= 0) return undefined;
  return { providerID: value.slice(0, slash), id: value.slice(slash + 1) };
}

export type ModelSelection =
  | { ok: true; entry: ModelEntry; model: LanguageModel }
  | { ok: false; reason: 'no-model' | 'model-not-found' | 'model-unavailable' };

export type SelectRunModelInput = {
  config: LaneConfig;
  agent?: { model?: ModelRef };
  modelRef?: ModelRef;
  resolveModel?: ModelResolver;
  supportsModel?: (entry: ModelEntry) => boolean;
  dev?: boolean;
};

/**
 * 一个入口决定本轮模型：
 * - 显式 ref（请求 / 角色 / lane.json）必须存在且能创建；
 * - 没有显式 ref 时，按目录顺序找第一个 supports 且 create 成功的条目。
 */
export function selectRunModel(input: SelectRunModelInput): ModelSelection {
  const entries = catalog(input.config);
  const explicit = input.modelRef ?? input.agent?.model ?? parseRef(input.config.model);
  if (explicit) {
    const entry = entries.find(
      (item) => item.info.provider === explicit.providerID && item.info.id === explicit.id
    );
    if (!entry) return { ok: false, reason: 'model-not-found' };
    const model = input.resolveModel?.(entry, { dev: input.dev });
    if (!model) return { ok: false, reason: 'model-unavailable' };
    return { ok: true, entry, model };
  }

  for (const entry of supportedEntries(entries, input.supportsModel)) {
    const model = input.resolveModel?.(entry, { dev: input.dev });
    if (model) return { ok: true, entry, model };
  }
  return { ok: false, reason: 'no-model' };
}

/** 用 AI SDK 的 provider registry 解析模型；不手写 URL。dev 下挂 DevTools 中间件记录请求。 */
export function createLanguageModel(
  entry: ModelEntry & { baseURL: string; apiKey: string },
  dev = false
): LanguageModel {
  const provider = createOpenAICompatible({
    name: entry.info.provider,
    baseURL: entry.baseURL,
    apiKey: entry.apiKey,
  });
  const registry = createProviderRegistry({ [entry.info.provider]: provider }, { separator: '/' });
  const model = registry.languageModel(
    `${entry.info.provider}/${entry.upstreamID}` as `${string}/${string}`
  );
  return dev ? wrapLanguageModel({ model, middleware: devToolsMiddleware() }) : model;
}
