import { describe, expect, it } from 'vitest';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  listSkills,
  parseSkillMarkdown,
  readSkill,
  resolveSkills,
  SkillNotFoundError,
} from '../src/skills';

async function skill(root: string, dir: string, content: string) {
  await mkdir(join(root, dir), { recursive: true });
  await writeFile(join(root, dir, 'SKILL.md'), content);
}

describe('parseSkillMarkdown', () => {
  it('支持单行、> 和 | 块标量', () => {
    expect(parseSkillMarkdown('---\nname: a\ndescription: 一句话\n---\n正文').description).toBe(
      '一句话'
    );
    expect(
      parseSkillMarkdown('---\nname: b\ndescription: >\n  第一行\n  第二行\n---\n正文').description
    ).toBe('第一行 第二行');
    expect(
      parseSkillMarkdown('---\nname: c\ndescription: |\n  第一行\n  第二行\n---\n正文').description
    ).toBe('第一行\n第二行');
  });
});

describe('skills', () => {
  it('列出合法技能、读正文、按 id 顺序解析', async () => {
    const root = await mkdtemp(join(tmpdir(), 'lane-skills-'));
    await skill(root, 'a', '---\nname: alpha\ndescription: 甲\n---\n# A\n内容');
    await skill(root, 'b', '---\nname: beta\ndescription: >\n  乙\n  说明\n---\n# B');
    await skill(root, 'bad', '---\nname: ../x\ndescription: 非法\n---\n# Bad');

    const list = listSkills(root);
    expect(list.map((entry) => entry.info.id)).toEqual(['alpha', 'beta']);
    expect(list[1].info.description).toBe('乙 说明');
    expect(await readSkill(list[0])).toBe('# A\n内容');
    expect(await resolveSkills(['beta', 'alpha'], root)).toEqual([
      { id: 'beta', name: 'beta', text: '# B' },
      { id: 'alpha', name: 'alpha', text: '# A\n内容' },
    ]);
  });

  it('缺技能抛 SkillNotFoundError，超大正文抛错', async () => {
    const root = await mkdtemp(join(tmpdir(), 'lane-skills-'));
    await expect(resolveSkills(['missing'], root)).rejects.toBeInstanceOf(SkillNotFoundError);
    await skill(
      root,
      'big',
      `---\nname: big\ndescription: 大\n---\n${'x'.repeat(256 * 1024 + 1)}`
    );
    await expect(readSkill(listSkills(root)[0])).rejects.toThrow(/256KB/);
  });
});
