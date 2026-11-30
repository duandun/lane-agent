import { access, mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { ipcMain } from 'electron';
import { embeddedDataDir } from '../service.js';

const MAX_BYTES = 1024 * 1024;
const IDENTITY_FILE = 'lane-identity.md';

// 与 embedded-host 传给服务端的 config.file 是同一个文件。
function configPath(): string {
  return join(embeddedDataDir(), 'opencode.json');
}

function identityPath(): string {
  return join(embeddedDataDir(), IDENTITY_FILE);
}

/**
 * app 级 opencode 配置（自定义模型、身份指令）：存在应用数据目录，跨项目生效，
 * 不写进用户的项目目录。服务端监听这个文件，改完自动热加载。
 */
export function registerConfigIpc() {
  ipcMain.handle('config:read', async () => {
    try {
      return await readFile(configPath(), 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return '';
      throw error;
    }
  });

  ipcMain.handle('config:write', async (_event, content: string) => {
    if (typeof content !== 'string' || Buffer.byteLength(content, 'utf8') > MAX_BYTES) {
      throw new Error('配置内容不合法');
    }
    // 写坏配置会让内嵌服务端加载失败，先确认是合法的 JSON 对象。
    const parsed = JSON.parse(content);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('配置内容不合法');
    }
    await mkdir(dirname(configPath()), { recursive: true });
    await writeFile(configPath(), content, 'utf8');
  });

  /**
   * 确保身份指令文件存在并返回绝对路径；调用方再把路径写进 app 配置的 instructions。
   * 已存在的文件不覆盖，用户可以自己改文案。
   */
  ipcMain.handle('config:ensureIdentity', async (_event, content: string) => {
    if (!content || typeof content !== 'string' || Buffer.byteLength(content, 'utf8') > MAX_BYTES) {
      throw new Error('身份指令内容不合法');
    }
    const file = identityPath();
    try {
      await access(file);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      await mkdir(dirname(file), { recursive: true });
      await writeFile(file, content, 'utf8');
    }
    return file;
  });
}
