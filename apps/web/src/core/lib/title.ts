/** 会话标题取第一条提问的首行，太长截断。 */
export function titleOf(text: string): string {
  const line = text.trim().split('\n')[0];
  return line.length > 60 ? `${line.slice(0, 60)}…` : line;
}
