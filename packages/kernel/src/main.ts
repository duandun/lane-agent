// 手动启动：bun run build:main && node dist/kernel.mjs
// 数据目录默认 ~/.local/share/lane，配置默认 ~/.config/lane/lane.json。
import { homedir } from 'node:os';
import { join } from 'node:path';
import { startLaneHost } from './embedded-host';

const CONFIG_PATH = process.env.LANE_CONFIG ?? join(homedir(), '.config', 'lane', 'lane.json');
const DATA_DIR = process.env.LANE_DATA_DIR ?? join(homedir(), '.local', 'share', 'lane');

async function main(): Promise<void> {
  const host = await startLaneHost({
    dataDir: DATA_DIR,
    configPath: CONFIG_PATH,
    cors: ['http://localhost:5173', 'http://127.0.0.1:5173'],
    defaultLocation: process.cwd(),
    dev: process.env.NODE_ENV !== 'production',
  });
  console.log(host.url);
  console.log(`token: ${host.token}`);

  const stop = () => {
    void host.close().then(() => process.exit(0));
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}

void main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
