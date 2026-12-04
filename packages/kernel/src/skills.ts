import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { lstat, mkdir, readFile, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { SkillInfo } from '@lane/lane-protocol';
import { resolveWithin } from './tools';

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
        block.push(lines[j].replace(/^ {2}/, ''));
        j++;
      }
      i = j - 1;
      meta[key] =
        value === '>' ? block.join(' ').replace(/\s+/g, ' ').trim() : block.join('\n').trim();
    } else if (value.startsWith('"') && value.endsWith('"')) {
      // 保存时用 JSON.stringify 加引号，这里还原转义；非法 JSON 退回去引号。
      try {
        meta[key] = String(JSON.parse(value));
      } catch {
        meta[key] = value.slice(1, -1).trim();
      }
    } else {
      meta[key] = value.replace(/^["']|["']$/g, '').trim();
    }
  }
  return {
    ...(meta.name ? { name: meta.name } : {}),
    description: meta.description ?? '',
    body: lines
      .slice(end + 1)
      .join('\n')
      .replace(/^\r?\n/, ''),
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

export type SaveSkillInput = {
  name: string;
  description: string;
  body: string;
  overwrite?: boolean;
};

export type SaveSkillResult =
  | { ok: true; path: string }
  | { ok: false; reason: 'invalid' | 'managed' | 'exists' | 'symlink'; message?: string };

/** skills CLI 管理的技能登记在 .skill-lock.json，不能被保存覆盖。 */
async function lockedSkills(root: string): Promise<Set<string>> {
  try {
    const parsed = JSON.parse(await readFile(join(root, '.skill-lock.json'), 'utf8')) as {
      skills?: Record<string, unknown>;
    };
    return new Set(Object.keys(parsed.skills ?? {}));
  } catch {
    return new Set();
  }
}

export function skillInfo(root: string): { root: string; agentDesktopBin: string | null } {
  const bin = join(
    root,
    'agent-desktop',
    'bin',
    process.platform === 'win32' ? 'agent-desktop.exe' : 'agent-desktop'
  );
  return { root, agentDesktopBin: existsSync(bin) ? bin : null };
}

/** 保存 SKILL.md；受管技能、软链接和同名覆盖规则与原 Electron IPC 一致。 */
export async function saveSkill(root: string, input: SaveSkillInput): Promise<SaveSkillResult> {
  if (
    !input ||
    typeof input.name !== 'string' ||
    typeof input.description !== 'string' ||
    typeof input.body !== 'string'
  ) {
    return { ok: false, reason: 'invalid', message: '参数不完整' };
  }

  const name = input.name.trim();
  if (!ID_RE.test(name)) {
    return { ok: false, reason: 'invalid', message: '名称只能是 kebab-case（a-z0-9-）' };
  }
  if (Buffer.byteLength(input.body, 'utf8') > MAX_BODY) {
    return { ok: false, reason: 'invalid', message: '正文超过 256KB' };
  }
  if (name === 'agent-desktop') {
    return { ok: false, reason: 'managed', message: '不能覆盖内置的 agent-desktop skill' };
  }

  await mkdir(root, { recursive: true });
  if ((await lockedSkills(root)).has(name)) {
    return { ok: false, reason: 'managed', message: '该 skill 由 skills CLI 管理，不能覆盖' };
  }

  // 目录本身是软链接时直接拒绝，避免借软链接改写别处。
  try {
    const stat = await lstat(join(root, name));
    if (stat.isSymbolicLink()) {
      return { ok: false, reason: 'symlink', message: '目标目录是软链接，已拒绝写入' };
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }

  const dir = await resolveWithin(root, name);
  if (existsSync(join(dir, '.installed'))) {
    return { ok: false, reason: 'managed', message: '该 skill 由 Lane 管理，不能覆盖' };
  }

  const file = join(dir, 'SKILL.md');
  let existing = false;
  try {
    const stat = await lstat(file);
    if (stat.isSymbolicLink()) {
      return { ok: false, reason: 'symlink', message: '目标文件是软链接，已拒绝写入' };
    }
    existing = true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  if (existing && !input.overwrite) {
    return { ok: false, reason: 'exists', message: '同名 skill 已存在' };
  }

  await mkdir(dir, { recursive: true });
  const content = `---\nname: ${name}\ndescription: ${JSON.stringify(input.description)}\n---\n\n${input.body.trim()}\n`;
  await writeFile(file, content, 'utf8');
  return { ok: true, path: file };
}

/** 已解析的技能正文。 */
export type ResolvedSkill = { id: string; name: string; text: string };

/** 技能来源：列表、保存和按 id 读取正文；本地文件系统是默认实现。 */
export type SkillSource = {
  /** 来源 id，例如 local。 */
  id: string;
  /** 列出可用技能；root 缺省时用 ~/.agents/skills。 */
  list(root?: string): Promise<SkillEntry[]> | SkillEntry[];
  /** 保存 SKILL.md；返回现有成功/失败结构。 */
  save(root: string, input: SaveSkillInput): Promise<SaveSkillResult>;
  /** 按 id 读取技能正文；缺失时抛 SkillNotFoundError。 */
  resolve(ids: string[], root?: string): Promise<ResolvedSkill[]>;
};

/** 内置本地技能来源。 */
export const localSkillSource: SkillSource = {
  id: 'local',
  list: (root) => listSkills(root),
  save: (root, input) => saveSkill(root, input),
  resolve: (ids, root) => resolveSkills(ids, root),
};
