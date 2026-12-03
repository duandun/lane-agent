import { contextBridge, ipcRenderer } from 'electron';

// 渲染进程只能看到桌面例外方法，拿不到完整的 ipcRenderer 或 Node API。
contextBridge.exposeInMainWorld('appBridge', {
  localService: () => ipcRenderer.invoke('service:local'),
  selectDirectory: () => ipcRenderer.invoke('dialog:selectDirectory'),
  openPath: (path: string) => ipcRenderer.invoke('shell:openPath', path),
  lan: {
    start: () => ipcRenderer.invoke('lan:start'),
    setCode: (code: string | null) => ipcRenderer.invoke('lan:setCode', code),
    stop: () => ipcRenderer.invoke('lan:stop'),
  },
});
