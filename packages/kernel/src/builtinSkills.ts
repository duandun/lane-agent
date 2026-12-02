import { readFileSync } from 'node:fs';

const ID_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
const cache = new Map<string, string>();

/**
 * 读内置技能正文：builtin-skills/<id>.md。
 * 构建时整个目录会拷到 bundle 旁边，所以 import.meta.url 在源码和产物里都指向正确位置。
 */
export function builtinSkillText(id: string): string | undefined {
  if (!ID_RE.test(id)) return undefined;
  const cached = cache.get(id);
  if (cached) return cached;
  try {
    const text = readFileSync(new URL(`./builtin-skills/${id}.md`, import.meta.url), 'utf8');
    cache.set(id, text);
    return text;
  } catch {
    return undefined;
  }
}
