/** 只放行 http(s)；没有协议时补 http://，localhost:3000 这类地址不会被当成协议。 */
export function normalizeBrowserURL(raw: string): string {
  const text = raw.trim();
  if (!text) return '';
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `http://${text}`;
  try {
    const url = new URL(withScheme);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : '';
  } catch {
    return '';
  }
}
