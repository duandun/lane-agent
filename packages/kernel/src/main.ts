// 手动启动：先打包再跑 node（bun 没有 node:sqlite，无法直接 bun 运行）：
//   bun build packages/kernel/src/main.ts --target node --outfile dist/kernel.mjs
//   node dist/kernel.mjs
import { mkdir, readFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import { createLaneServer, issueToken } from './index';

/** opencode.json 里一个供应商；`providers`/`settings` 与 `provider`/`options` 两种写法都兼容。 */
type ProviderEntry = {
  name?: string;
  package?: string;
  npm?: string;
  env?: string[];
  settings?: { baseURL?: string; apiKey?: string };
  options?: { baseURL?: string; apiKey?: string };
  models?: Record<string, unknown>;
};

const CONFIG_PATH =
  process.env.LANE_CONFIG ?? join(homedir(), '.config', 'opencode', 'opencode.json');

/** 会话/消息库落在数据目录；SQLite 会自行建库文件，这里只需保证目录存在。 */
const DATA_DIR = process.env.LANE_DATA_DIR ?? join(homedir(), '.local', 'share', 'lane');

/** 手动启动：读全局 opencode.json 的第一个 OpenAI 兼容供应商，监听随机端口。 */
async function main(): Promise<void> {
  const config = JSON.parse(await readFile(CONFIG_PATH, 'utf8')) as {
    providers?: Record<string, ProviderEntry>;
    provider?: Record<string, ProviderEntry>;
  };
  const providers = Object.values(config.providers ?? config.provider ?? {});
  const provider = providers.find((p) => /openai-compatible/.test(p.package ?? p.npm ?? ''));
  if (!provider) throw new Error(`配置里没有 OpenAI 兼容供应商：${CONFIG_PATH}`);

  const baseURL = provider.settings?.baseURL ?? provider.options?.baseURL;
  const modelId = Object.keys(provider.models ?? {})[0];
  if (!baseURL || !modelId) throw new Error('供应商缺少 baseURL 或 models');
  const apiKey =
    provider.settings?.apiKey ??
    provider.options?.apiKey ??
    (provider.env?.[0] ? process.env[provider.env[0]] : undefined);
  if (!apiKey) {
    throw new Error(
      `供应商缺少 apiKey（也未在环境变量 ${provider.env?.[0] ?? '(未声明)'} 中设置）`
    );
  }

  const model = createOpenAICompatible({
    name: provider.name ?? 'lane',
    baseURL,
    apiKey,
  }).chatModel(modelId);

  await mkdir(DATA_DIR, { recursive: true });
  const { token } = issueToken(24 * 60 * 60 * 1000);
  const server = createLaneServer({
    root: process.cwd(),
    token,
    model,
    databasePath: join(DATA_DIR, 'opencode.db'),
  }).listen(0, '127.0.0.1', () => {
    const port = (server.address() as AddressInfo).port;
    console.log(`http://127.0.0.1:${port}`);
    console.log(`token: ${token}`);
  });
}

void main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
