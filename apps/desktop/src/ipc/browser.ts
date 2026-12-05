import { ipcMain } from 'electron';
import {
  backBrowser,
  closeBrowserView,
  forwardBrowser,
  navigateBrowser,
  openBrowserPanel,
  reloadBrowser,
  setBrowserBounds,
  setBrowserViewVisible,
} from '../browserView.js';

/** 右侧浏览器面板的渲染端入口：只暴露面板需要的导航和布局操作。 */
export function registerBrowserIpc() {
  ipcMain.handle('browser:openPanel', () => openBrowserPanel());
  ipcMain.handle('browser:setVisible', (_event, visible) => setBrowserViewVisible(visible));
  ipcMain.handle('browser:setBounds', (_event, value) => setBrowserBounds(value));
  ipcMain.handle('browser:navigate', (_event, value) => navigateBrowser(value));
  ipcMain.handle('browser:back', () => backBrowser());
  ipcMain.handle('browser:forward', () => forwardBrowser());
  ipcMain.handle('browser:reload', () => reloadBrowser());
  ipcMain.handle('browser:close', () => closeBrowserView());
}
