import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import { createProviderRegistry, wrapLanguageModel, type LanguageModel } from 'ai';
import type { ModelAdapter } from '@lane/lane-plugin';
import type { LaneModelInfo, ModelRef } from '@lane/lane-protocol';
import type { LaneConfig, ModelConfig, ProviderConfig } from '../config';
import { devToolsMiddleware } from '@ai-sdk/devtools';

/** 模型目录条目；`upstreamID` 是真正传给供应商的 id。 */
export type ModelEntry = {
  info: LaneModelInfo;
  baseURL: string;
  apiKey: string;
  upstreamID: string;
};

/** 插件/适配器提供的模型解析；返回 undefined 表示当前没有可用适配器。 */
export type ModelResolver = (
  entry: ModelEntry,
  options: { dev?: boolean }
) => LanguageModel | undefined;

/** 内核侧模型适配器；目录已过滤成 OpenAI 兼容 provider。 */
export type KernelModelAdapter = ModelAdapter<ModelEntry, LanguageModel>;

/** 内置 OpenAI 兼容适配器：所有目录条目都支持。 */
export const openAICompatibleModelAdapter: KernelModelAdapter = {
  id: 'openai-compatible',
  supports: () => true,
  create: (entry, { dev }) => createLanguageModel(entry, dev),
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

/** 旧接口保留给尚未切换的调用方；M3 之后由 `catalog` 取代。 */
export function listModels(): LaneModelInfo[] {
  return MODELS;
}

function isOpenAICompatible(provider: ProviderConfig): boolean {
  const pkg = provider.package ?? provider.npm;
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

/** 从 lane.json 的 providers 构建可用模型目录。 */
export function catalog(config: LaneConfig): ModelEntry[] {
  const entries: ModelEntry[] = [];
  for (const [providerID, provider] of Object.entries(config.providers ?? {})) {
    if (!isOpenAICompatible(provider)) continue;
    const baseURL = baseURLOf(provider);
    const apiKey = apiKeyOf(provider);
    if (!baseURL || !apiKey) continue;
    for (const [modelID, model] of Object.entries(provider.models ?? {})) {
      entries.push({
        info: infoOf(providerID, modelID, model),
        baseURL,
        apiKey,
        upstreamID: model.modelID ?? modelID,
      });
    }
  }
  return entries;
}

export function selectModel(entries: ModelEntry[], ref?: ModelRef): ModelEntry | undefined {
  if (!ref) return undefined;
  return entries.find(
    (entry) => entry.info.provider === ref.providerID && entry.info.id === ref.id
  );
}

function parseRef(value: string | undefined): ModelRef | undefined {
  if (!value) return undefined;
  const slash = value.indexOf('/');
  if (slash <= 0) return undefined;
  return { providerID: value.slice(0, slash), id: value.slice(slash + 1) };
}

/** 默认模型顺序：agent.model → config.model → 目录第一项。 */
export function defaultModelRef(
  config: LaneConfig,
  agent?: { model?: ModelRef }
): ModelRef | undefined {
  if (agent?.model) return agent.model;
  const configured = parseRef(config.model);
  if (configured) return configured;
  const first = catalog(config)[0];
  return first ? { providerID: first.info.provider, id: first.info.id } : undefined;
}

/** 用 AI SDK 的 provider registry 解析模型；不手写 URL。dev 下挂 DevTools 中间件记录请求。 */
export function createLanguageModel(entry: ModelEntry, dev = false): LanguageModel {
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
