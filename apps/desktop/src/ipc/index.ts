import { registerBrowserIpc } from './browser.js';
import { registerDialogIpc } from './dialog.js';
import { registerLanIpc } from './lan.js';
import { registerLocalServiceIpc } from './local.js';
import { registerShellIpc } from './shell.js';

/**
 * Node 能力的唯一入口：只保留浏览器拿不到的桌面例外（内嵌服务、选目录、
 * 打开路径、手机直连）。文件/配置/技能都走内核 HTTP 接口。
 */
export function registerIpc() {
  registerLocalServiceIpc();
  registerDialogIpc();
  registerShellIpc();
  registerLanIpc();
  registerBrowserIpc();
}
