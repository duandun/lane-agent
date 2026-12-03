export type LocalService = {
  url: string;
  token: string;
};

export type PhoneLanInfo = {
  port: number;
  token: string;
  candidates: string[];
};

export type AppBridge = {
  localService: () => Promise<LocalService | null>;
  selectDirectory: () => Promise<string | null>;
  /** 用系统文件管理器打开路径。 */
  openPath: (path: string) => Promise<void>;
  lan: {
    start: () => Promise<PhoneLanInfo>;
    setCode: (code: string | null) => Promise<void>;
    stop: () => Promise<void>;
  };
};

declare global {
  interface Window {
    appBridge?: AppBridge;
  }
}

/** 浏览器里没有 preload，这里是 undefined。 */
export const appBridge = typeof window === 'undefined' ? undefined : window.appBridge;
