import { BrowserWindow, WebContentsView, shell, type Rectangle } from 'electron';

export const MIN_WINDOW_WIDTH = 960;

export type BrowserState = {
  url: string;
  title: string;
  canGoBack: boolean;
  canGoForward: boolean;
  loading: boolean;
};

let win: BrowserWindow | null = null;
let view: WebContentsView | null = null;
let bounds: Rectangle | null = null;
/** 面板还没布局好时先记住要打开的地址，等 bounds 到了再创建视图。 */
let pendingURL: string | null = null;
/** 面板是否打开；关闭后迟到的 bounds 不能把视图重新创建出来。 */
let panelOpen = false;
/** 拖拽分隔条时视图暂时隐藏；如果视图还没创建，创建时也要保持隐藏。 */
let viewVisible = true;

const EMPTY: BrowserState = {
  url: '',
  title: '',
  canGoBack: false,
  canGoForward: false,
  loading: false,
};

function state(): BrowserState {
  if (!view || view.webContents.isDestroyed()) return EMPTY;
  const contents = view.webContents;
  return {
    url: contents.getURL(),
    title: contents.getTitle(),
    canGoBack: contents.navigationHistory.canGoBack(),
    canGoForward: contents.navigationHistory.canGoForward(),
    loading: contents.isLoading(),
  };
}

function sendState(): void {
  if (win && !win.isDestroyed()) win.webContents.send('browser:state', state());
}

function parseBounds(input: unknown): Rectangle | null {
  const value = input as Partial<Record<'x' | 'y' | 'width' | 'height', unknown>> | null;
  if (!value) return null;
  const [x, y, width, height] = [value.x, value.y, value.width, value.height].map(Number);
  if (![x, y, width, height].every(Number.isFinite) || width <= 0 || height <= 0) return null;
  return {
    x: Math.max(0, Math.round(x)),
    y: Math.max(0, Math.round(y)),
    width: Math.round(width),
    height: Math.round(height),
  };
}

function ensureView(): void {
  if (view && view.webContents.isDestroyed()) view = null;
  if (view || !win || !bounds) return;

  const created = new WebContentsView({
    webPreferences: {
      // 和主界面隔离的持久会话；登录态由 ticket 06 继续加固。
      partition: 'persist:lane-browser',
      sandbox: true,
    },
  });
  created.setBackgroundColor('#ffffff');
  created.setBounds(bounds);
  created.setVisible(viewVisible);
  win.contentView.addChildView(created);

  created.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  created.webContents.on('did-navigate', sendState);
  created.webContents.on('did-navigate-in-page', sendState);
  created.webContents.on('did-start-loading', sendState);
  created.webContents.on('did-stop-loading', sendState);
  created.webContents.on('page-title-updated', sendState);
  created.webContents.on('destroyed', () => {
    if (view === created) view = null;
  });

  view = created;
  const url = pendingURL;
  pendingURL = null;
  void created.webContents.loadURL(url ?? 'about:blank');
  sendState();
}

/** 打开面板：浏览器直接占用聊天区右侧宽度，窗口大小保持不变。 */
export function openBrowserPanel(): void {
  if (panelOpen) return;
  panelOpen = true;
  viewVisible = true;
}

/** 拖拽分隔条时临时隐藏原生视图，避免它抢走经过面板区域的指针事件。 */
export function setBrowserViewVisible(visible: unknown): void {
  viewVisible = visible === true;
  if (!panelOpen || !view || view.webContents.isDestroyed()) return;
  view.setVisible(viewVisible);
}

/** 面板占位块的位置变化：没有视图就创建，有视图就跟着移动。 */
export function setBrowserBounds(input: unknown): void {
  const rect = parseBounds(input);
  if (!rect) return;
  bounds = rect;
  if (!panelOpen) return;
  ensureView();
  view?.setBounds(rect);
}

export function navigateBrowser(raw: unknown): void {
  const text = typeof raw === 'string' ? raw.trim() : '';
  if (!/^https?:\/\//i.test(text)) throw new Error('invalid-url');
  if (!win || win.isDestroyed()) throw new Error('no-window');
  if (!panelOpen) throw new Error('no-panel');
  if (!bounds) {
    pendingURL = text;
    return;
  }
  ensureView();
  void view?.webContents.loadURL(text);
}

export function backBrowser(): void {
  if (view?.webContents.navigationHistory.canGoBack()) view.webContents.navigationHistory.goBack();
}

export function forwardBrowser(): void {
  if (view?.webContents.navigationHistory.canGoForward()) {
    view.webContents.navigationHistory.goForward();
  }
}

export function reloadBrowser(): void {
  view?.webContents.reload();
}

export function closeBrowserView(): void {
  const current = view;
  view = null;
  bounds = null;
  pendingURL = null;
  panelOpen = false;
  viewVisible = true;
  if (current) {
    if (win && !win.isDestroyed()) win.contentView.removeChildView(current);
    try {
      current.webContents.close();
    } catch {
      // 已经销毁时 close 会抛；面板关闭本身不需要额外处理。
    }
  }
  sendState();
}

export function setBrowserWindow(value: BrowserWindow): void {
  view = null;
  bounds = null;
  pendingURL = null;
  panelOpen = false;
  viewVisible = true;
  win = value;
  value.on('closed', () => {
    closeBrowserView();
    win = null;
  });
  // 渲染端整页刷新（例如 Vite full reload）会重置 React 状态；
  // 原生视图不跟着拆掉就会浮在空界面上。
  value.webContents.on('did-start-loading', closeBrowserView);
}
