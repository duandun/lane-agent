import { app, BrowserWindow, dialog, screen, shell } from 'electron';
import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdirSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { closeBrowserView, MIN_WINDOW_WIDTH, setBrowserWindow } from './browserView.js';
import { registerIpc } from './ipc/index.js';
import { ensureLocalService } from './service.js';
import { stopEmbeddedService } from './embedded.js';
import { installAgentDesktopSkill } from './skill.js';

const DIST = fileURLToPath(new URL('../dist', import.meta.url));
const PRELOAD = fileURLToPath(new URL('./preload.cjs', import.meta.url));
const DEV_URL = process.env.ELECTRON_START_URL ?? 'http://localhost:5173';
const PORT = 5173;

const MIME: Record<string, string> = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.woff2': 'font/woff2',
  '.wasm': 'application/wasm',
};

/**
 * 打包后为什么还要本地 HTTP 服务：Lane 内核只放行 cors 里写明的 Origin，
 * 而 file:// 的 Origin 是 null，会被拒。用固定的 localhost:5173 起个静态服务绕开，
 * 端口写死是为了让 Origin 稳定，CORS 只需配一次。
 */
let serving: Promise<number> | null = null;
function serveDist(): Promise<number> {
  serving ??= new Promise<number>((resolve, reject) => {
    const server = createServer(async (req, res) => {
      try {
        const path = decodeURIComponent(new URL(req.url ?? '/', 'http://localhost').pathname);
        const file = normalize(join(DIST, path === '/' ? 'index.html' : path));
        if (!file.startsWith(DIST + sep)) {
          res.writeHead(403).end();
          return;
        }
        const body = await readFile(file);
        res
          .writeHead(200, { 'content-type': MIME[extname(file)] ?? 'application/octet-stream' })
          .end(body);
      } catch {
        res.writeHead(404).end();
      }
    });
    server.once('error', (error) => {
      const code = (error as NodeJS.ErrnoException).code;
      reject(
        code === 'EADDRINUSE'
          ? new Error(`端口 ${PORT} 被占用，请先关闭占用它的程序（例如 Vite 开发服务器）`)
          : error
      );
    });
    server.listen(PORT, 'localhost', () => resolve(PORT));
  });
  return serving;
}

async function load(win: BrowserWindow, url: string, retries = 100): Promise<void> {
  try {
    await win.loadURL(url);
  } catch (error) {
    // dev 下 Electron 可能比 Vite 先起来，轮询等它就绪。
    if (retries === 0) throw error;
    setTimeout(() => void load(win, url, retries - 1), 300);
  }
}

// 免安装版把配置和数据库放在 exe 旁边（portable target 注入这个变量），否则仍在 AppData。
// setPath 要求目录已存在；sessionData 不跟着 userData 自动改，否则 localStorage 仍留在 AppData。
const portableDir = process.env.PORTABLE_EXECUTABLE_DIR;
if (portableDir) {
  const data = join(portableDir, 'lane-agent-data');
  mkdirSync(data, { recursive: true });
  app.setPath('userData', data);
  app.setPath('sessionData', data);
  // Windows 隐藏属性要每条启动都设一次（用户可能手动取消）；失败只是外观问题，不管。
  if (process.platform === 'win32') execFile('attrib', ['+h', data], () => {});
}

const dev = process.argv.includes('--dev');

function fail(error: unknown) {
  dialog.showErrorBox('Lane 启动失败', error instanceof Error ? error.message : String(error));
  app.quit();
}

async function createWindow() {
  const workArea = screen.getPrimaryDisplay().workAreaSize;
  const win = new BrowserWindow({
    // 初始对话面板更宽，但不超出当前屏幕工作区。
    width: Math.min(1440, workArea.width),
    height: Math.min(800, workArea.height),
    // 右侧浏览器面板固定 480px，窗口再窄聊天区就没法用了。
    minWidth: MIN_WINDOW_WIDTH,
    webPreferences: {
      preload: PRELOAD,
    },
  });
  setBrowserWindow(win);
  // 外部链接交给系统浏览器，不在 Electron 里新开窗口。
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (event, url) => {
    if (url === win.webContents.getURL()) return;
    event.preventDefault();
    if (/^https?:\/\//i.test(url)) void shell.openExternal(url);
  });
  await load(win, dev ? DEV_URL : `http://localhost:${await serveDist()}/`);
}

app
  .whenReady()
  .then(async () => {
    registerIpc();
    void ensureLocalService();
    await installAgentDesktopSkill().catch((error) => {
      console.error('agent-desktop skill 安装失败：', error);
    });
    return createWindow();
  })
  .catch(fail);

// 退出前先停掉内嵌 server，让它关掉 HTTP 和 SQLite；停不下来时 stopEmbeddedService 3 秒后强杀。
let quitting = false;
app.on('before-quit', (event) => {
  if (quitting) return;
  event.preventDefault();
  quitting = true;
  closeBrowserView();
  stopEmbeddedService()
    .catch((error) => console.error('停止内嵌服务失败：', error))
    .finally(() => app.quit());
});
app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) createWindow().catch(fail);
});
