export const CHAT_SCOPE_ID = 'lane-chat-scope';

/**
 * 弹窗和 message 挂到聊天列，而不是整个窗口。
 * 右侧浏览器面板以后是原生视图，永远盖在 HTML 上；挂在聊天列才能不被它遮住。
 */
export function chatScopeContainer(): HTMLElement {
  return document.getElementById(CHAT_SCOPE_ID) ?? document.body;
}
