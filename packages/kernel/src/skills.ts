import { readdirSync, readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { SkillInfo } from '@lane/lane-protocol';

const ID_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
const MAX_BODY = 256 * 1024;

export type SkillEntry = { info: SkillInfo; path: string };

export class SkillNotFoundError extends Error {
  constructor(id: string) {
    super(`技能不存在：${id}`);
    this.name = 'SkillNotFoundError';
  }
}

type Parsed = { name?: string; description: string; body: string };

/** 只解析 name/description 的极简 frontmatter，支持单行、引号和 > / | 块标量。 */
export function parseSkillMarkdown(text: string): Parsed {
  const lines = text.split(/\r?\n/);
  if (lines[0]?.trim() !== '---') return { description: '', body: text };
  let end = -1;
  for (let i = 1; i < lines.length; i++) {
    if (lines[i].trim() === '---') {
      end = i;
      break;
    }
  }
  if (end < 0) return { description: '', body: text };

  const meta: Record<string, string> = {};
  for (let i = 1; i < end; i++) {
    const match = lines[i].match(/^([A-Za-z0-9_-]+):\s*(.*)$/);
    if (!match) continue;
    const [, key, value] = match;
    if (value === '>' || value === '|') {
      const block: string[] = [];
      let j = i + 1;
      while (j < end && (lines[j].startsWith('  ') || lines[j].trim() === '')) {
        block.push(lines[j].replace(/^  /, ''));
        j++;
      }
      i = j - 1;
      meta[key] =
        value === '>'
          ? block.join(' ').replace(/\s+/g, ' ').trim()
          : block.join('\n').trim();
    } else {
      meta[key] = value.replace(/^["']|["']$/g, '').trim();
    }
  }
  return {
    ...(meta.name ? { name: meta.name } : {}),
    description: meta.description ?? '',
    body: lines.slice(end + 1).join('\n').replace(/^\r?\n/, ''),
  };
}

/** 扫一层子目录的 SKILL.md；默认 ~/.agents/skills。 */
export function listSkills(root = join(homedir(), '.agents', 'skills')): SkillEntry[] {
  const entries: SkillEntry[] = [];
  let names: string[];
  try {
    names = readdirSync(root).sort();
  } catch {
    return entries;
  }
  for (const dir of names) {
    const path = join(root, dir, 'SKILL.md');
    let text: string;
    try {
      text = readFileSync(path, 'utf8');
    } catch {
      continue;
    }
    const parsed = parseSkillMarkdown(text);
    const id = parsed.name ?? dir;
    if (!ID_RE.test(id)) continue;
    entries.push({
      info: { id, name: id, description: parsed.description },
      path,
    });
  }
  return entries;
}

/** 读技能正文（已去 frontmatter），超过 256KB 拒绝。 */
export async function readSkill(entry: SkillEntry): Promise<string> {
  const text = await readFile(entry.path, 'utf8');
  const body = parseSkillMarkdown(text).body;
  if (Buffer.byteLength(body, 'utf8') > MAX_BODY) {
    throw new Error(`技能正文超过 256KB：${entry.info.id}`);
  }
  return body;
}

export async function resolveSkills(
  ids: string[],
  root?: string
): Promise<Array<{ id: string; name: string; text: string }>> {
  const byId = new Map(listSkills(root).map((entry) => [entry.info.id, entry]));
  const out: Array<{ id: string; name: string; text: string }> = [];
  for (const id of ids) {
    const entry = byId.get(id);
    if (!entry) throw new SkillNotFoundError(id);
    out.push({ id, name: entry.info.name, text: await readSkill(entry) });
  }
  return out;
}
