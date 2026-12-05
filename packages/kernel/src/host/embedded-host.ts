import { mkdir, readFile, writeFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { dirname, join } from 'node:path';
import { issueToken } from '../server/auth';
import { createLaneServer } from '../server';

export type LaneHostOptions = {
  dataDir: string;
  cors: string[];
  defaultLocation: string;
  /** 手动启动可指到 ~/.config/lane/lane.json；桌面端默认 dataDir/lane.json。 */
  configPath?: string;
  skillsRoot?: string;
  /** dev 模式：失败时把上游原始错误返回给渲染端。 */
  dev?: boolean;
};

export type LaneHost = {
  url: string;
  token: string;
  close: () => Promise<void>;
};

/** 起一个监听 127.0.0.1 随机端口的 Lane 内核；Electron 与 CLI 共用。 */
export async function startLaneHost(input: LaneHostOptions): Promise<LaneHost> {
  await mkdir(input.dataDir, { recursive: true });
  const configPath = input.configPath ?? join(input.dataDir, 'lane.json');
  await mkdir(dirname(configPath), { recursive: true });
  try {
    await readFile(configPath, 'utf8');
  } catch {
    await writeFile(configPath, '{}\n', 'utf8');
  }

  const { token } = issueToken(30 * 24 * 60 * 60 * 1000);
  const { app, close: closeLaneServer } = await createLaneServer({
    token,
    dataDir: input.dataDir,
    configPath,
    defaultLocation: input.defaultLocation,
    cors: input.cors,
    ...(input.skillsRoot ? { skillsRoot: input.skillsRoot } : {}),
    dev: input.dev,
  });
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>((resolve, reject) => {
    server.once('listening', () => resolve());
    server.once('error', reject);
  });
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    url,
    token,
    close: async () => {
      await new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      });
      await closeLaneServer();
    },
  };
}

type ParentPort = {
  on: (event: 'message', handler: (message: any) => void) => void;
  postMessage: (message: unknown) => void;
};

/** 在 Electron utilityProcess 里监听主进程消息；普通 node 导入时不注册。 */
const parentPort = (process as unknown as { parentPort?: ParentPort }).parentPort;
if (parentPort) {
  const port = parentPort;
  let host: LaneHost | undefined;

  async function handleMessage(message: any): Promise<void> {
    if (message?.type === 'start') {
      try {
        host = await startLaneHost({
          dataDir: String(message.dataDir),
          cors: Array.isArray(message.cors) ? message.cors.map(String) : [],
          defaultLocation: String(message.defaultLocation ?? process.cwd()),
          ...(message.skillsRoot ? { skillsRoot: String(message.skillsRoot) } : {}),
          dev: message.dev === true,
        });
        port.postMessage({ type: 'ready', url: host.url, token: host.token });
      } catch (error) {
        port.postMessage({
          type: 'error',
          message: error instanceof Error ? error.message : String(error),
        });
      }
      return;
    }
    if (message?.type === 'stop') {
      await host?.close();
      process.exit(0);
    }
  }

  port.on('message', (event) => {
    // Electron 的 parentPort 消息是 MessageEvent，数据在 .data；普通 node 注入时可能是原对象。
    const message = (event as unknown as { data?: unknown })?.data ?? event;
    void handleMessage(message);
  });
}
