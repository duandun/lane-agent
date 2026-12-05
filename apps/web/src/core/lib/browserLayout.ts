export const DEFAULT_BROWSER_WIDTH = 480;
export const MIN_BROWSER_WIDTH = 280;
export const MAX_BROWSER_WIDTH = 900;
/** 左侧会话栏 + 聊天区至少保留的空间，避免浏览器面板拖得太宽。 */
const CHAT_RESERVED_WIDTH = 680;

export function browserWidthMax(viewport: number): number {
  return Math.min(
    MAX_BROWSER_WIDTH,
    Math.max(MIN_BROWSER_WIDTH, viewport - CHAT_RESERVED_WIDTH)
  );
}

export function clampBrowserWidth(width: number, viewport: number): number {
  return Math.min(browserWidthMax(viewport), Math.max(MIN_BROWSER_WIDTH, Math.round(width)));
}
