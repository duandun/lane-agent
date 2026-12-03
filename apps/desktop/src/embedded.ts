import { fileURLToPath } from 'node:url';
import { utilityProcess, type UtilityProcess } from 'electron';

export type EmbeddedService = {
  url: string;
  token: string;
};

// 编译后在 dist-electron 里与 main.js 同级。
const HOST = fileURLToPath(new URL('./lane-host.mjs', import.meta.url));

let child: UtilityProcess | null = null;
let service: EmbeddedService | null = null;
let starting: Promise<EmbeddedService> | null = null;

/** 用 Electron utilityProcess 跑 Lane 内核，渲染进程通过 HTTP + Bearer token 连接。 */
export async function startEmbeddedService(
  dataDir: string,
  cors: string[] = ['http://localhost:5173']
): Promise<EmbeddedService> {
  if (service) return service;
  if (starting) return starting;

  starting = (async () => {
    const dev = process.argv.includes('--dev');
    const proc = utilityProcess.fork(HOST, [], {
      stdio: 'pipe',
      ...(dev ? { execArgv: ['--inspect=9230'] } : {}),
    });
    child = proc;
    proc.stdout?.on('data', (chunk) => console.log('[embedded]', String(chunk).trim()));
    proc.stderr?.on('data', (chunk) => console.error('[embedded]', String(chunk).trim()));
    proc.on('exit', () => {
      if (child === proc) {
        child = null;
        service = null;
      }
    });

    return new Promise<EmbeddedService>((resolve, reject) => {
      const timer = setTimeout(() => {
        proc.kill();
        reject(new Error('内嵌 Lane 服务启动超时'));
      }, 30_000);
      const settle = () => clearTimeout(timer);

      proc.on(
        'message',
        (message: { type?: string; url?: string; token?: string; message?: string }) => {
          if (message?.type === 'ready' && message.url && message.token) {
            settle();
            resolve({ url: message.url, token: message.token });
            return;
          }
          if (message?.type === 'error') {
            settle();
            proc.kill();
            reject(new Error(message.message ?? '内嵌 Lane 服务启动失败'));
          }
        }
      );
      proc.once('exit', (code) => {
        settle();
        reject(new Error(`内嵌 Lane 服务启动失败（code ${code}）`));
      });

      proc.postMessage({
        type: 'start',
        dataDir,
        cors,
        defaultLocation: process.cwd(),
        dev,
      });
    });
  })().then((value) => {
    service = value;
    return value;
  });

  try {
    return await starting;
  } finally {
    starting = null;
  }
}

export async function stopEmbeddedService(): Promise<void> {
  const proc = child;
  child = null;
  service = null;
  if (!proc) return;
  await new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      proc.kill();
      resolve();
    }, 3000);
    proc.once('exit', () => {
      clearTimeout(timer);
      resolve();
    });
    proc.postMessage({ type: 'stop' });
  });
}
