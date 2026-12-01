/** 模型目录条目；M1 只做静态表，后续可被用户配置覆盖。 */
export type LaneModelInfo = {
  id: string;
  name: string;
  provider: string;
  capabilities: { input: Array<'text' | 'image'> };
  limit: { context: number; output: number };
  cost: { input: number; output: number };
};

const model = (
  provider: string,
  id: string,
  name: string,
  image = false,
  context = 200_000
): LaneModelInfo => ({
  id,
  name,
  provider,
  capabilities: { input: image ? ['text', 'image'] : ['text'] },
  limit: { context, output: Math.floor(context / 4) },
  cost: { input: 0, output: 0 }, // M1 不计费，价格占位为 0
});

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

export function listModels(): LaneModelInfo[] {
  return MODELS;
}
