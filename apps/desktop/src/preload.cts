import { contextBridge, ipcRenderer } from 'electron';

// 浏览器面板只有一个，状态监听也只需要一个；避免返回闭包穿过 contextBridge。
let browserState: ((event: unknown, state: unknown) => void) | null = null;

// 渲染进程只能看到桌面例外方法，拿不到完整的 ipcRenderer 或 Node API。
contextBridge.exposeInMainWorld('appBridge', {
  localService: () => ipcRenderer.invoke('service:local'),
  selectDirectory: () => ipcRenderer.invoke('dialog:selectDirectory'),
  openPath: (path: string) => ipcRenderer.invoke('shell:openPath', path),
  browser: {
    openPanel: () => ipcRenderer.invoke('browser:openPanel'),
    setVisible: (visible: boolean) => ipcRenderer.invoke('browser:setVisible', visible),
    setBounds: (bounds: unknown) => ipcRenderer.invoke('browser:setBounds', bounds),
    navigate: (url: string) => ipcRenderer.invoke('browser:navigate', url),
    back: () => ipcRenderer.invoke('browser:back'),
    forward: () => ipcRenderer.invoke('browser:forward'),
    reload: () => ipcRenderer.invoke('browser:reload'),
    close: () => ipcRenderer.invoke('browser:close'),
    onState: (listener: (state: unknown) => void) => {
      if (browserState) ipcRenderer.removeListener('browser:state', browserState);
      browserState = (_event, state) => listener(state);
      ipcRenderer.on('browser:state', browserState);
    },
    offState: () => {
      if (browserState) ipcRenderer.removeListener('browser:state', browserState);
      browserState = null;
    },
  },
  lan: {
    start: () => ipcRenderer.invoke('lan:start'),
    setCode: (code: string | null) => ipcRenderer.invoke('lan:setCode', code),
    stop: () => ipcRenderer.invoke('lan:stop'),
  },
});
