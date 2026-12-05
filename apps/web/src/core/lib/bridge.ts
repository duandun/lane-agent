export type LocalService = {
  url: string;
  token: string;
};

export type PhoneLanInfo = {
  port: number;
  token: string;
  candidates: string[];
};

export type BrowserBounds = {
  x: number;
  y: number;
  width: number;
  height: number;
};

export type BrowserState = {
  url: string;
  title: string;
  canGoBack: boolean;
  canGoForward: boolean;
  loading: boolean;
};

export type AppBridge = {
  localService: () => Promise<LocalService | null>;
  selectDirectory: () => Promise<string | null>;
  /** 用系统文件管理器打开路径。 */
  openPath: (path: string) => Promise<void>;
  browser: {
    openPanel: () => Promise<void>;
    setVisible: (visible: boolean) => Promise<void>;
    setBounds: (bounds: BrowserBounds) => Promise<void>;
    navigate: (url: string) => Promise<void>;
    back: () => Promise<void>;
    forward: () => Promise<void>;
    reload: () => Promise<void>;
    close: () => Promise<void>;
    onState: (listener: (state: BrowserState) => void) => void;
    offState: () => void;
  };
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
