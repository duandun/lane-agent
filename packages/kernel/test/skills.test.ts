import { describe, expect, it } from 'vitest';
import type { AddressInfo } from 'node:net';
import { mkdir, mkdtemp, readFile, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  listSkills,
  parseSkillMarkdown,
  readSkill,
  resolveSkills,
  saveSkill,
  skillInfo,
  SkillNotFoundError,
} from '../src/agent/skills';
import { createLaneServer, issueToken } from '../src/server';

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
    await skill(root, 'big', `---\nname: big\ndescription: 大\n---\n${'x'.repeat(256 * 1024 + 1)}`);
    await expect(readSkill(listSkills(root)[0])).rejects.toThrow(/256KB/);
  });
});

describe('saveSkill', () => {
  it('保存合法技能，frontmatter 使用 JSON 引号描述', async () => {
    const root = await mkdtemp(join(tmpdir(), 'lane-skills-'));
    const result = await saveSkill(root, {
      name: 'demo',
      description: '演示 "技能"',
      body: '# Demo\n内容',
    });

    const path = join(root, 'demo', 'SKILL.md');
    expect(result).toEqual({ ok: true, path });
    const text = await readFile(path, 'utf8');
    expect(text).toBe('---\nname: demo\ndescription: "演示 \\"技能\\""\n---\n\n# Demo\n内容\n');
    expect(parseSkillMarkdown(text).description).toBe('演示 "技能"');
  });

  it('受管技能 / .installed / 同名未覆盖 / 软链接均拒绝', async () => {
    const root = await mkdtemp(join(tmpdir(), 'lane-skills-'));
    const body = '# 正文';
    await writeFile(join(root, '.skill-lock.json'), JSON.stringify({ skills: { locked: {} } }));

    expect(await saveSkill(root, { name: 'locked', description: 'd', body })).toMatchObject({
      ok: false,
      reason: 'managed',
    });
    expect(await saveSkill(root, { name: 'agent-desktop', description: 'd', body })).toMatchObject({
      ok: false,
      reason: 'managed',
    });

    await mkdir(join(root, 'installed'), { recursive: true });
    await writeFile(join(root, 'installed', '.installed'), '');
    expect(await saveSkill(root, { name: 'installed', description: 'd', body })).toMatchObject({
      ok: false,
      reason: 'managed',
    });

    expect(await saveSkill(root, { name: 'Bad_Name', description: 'd', body })).toMatchObject({
      ok: false,
      reason: 'invalid',
    });
    expect(
      await saveSkill(root, { name: 'big', description: 'd', body: 'x'.repeat(256 * 1024 + 1) })
    ).toMatchObject({ ok: false, reason: 'invalid' });

    expect(await saveSkill(root, { name: 'demo', description: 'd', body })).toMatchObject({
      ok: true,
    });
    expect(await saveSkill(root, { name: 'demo', description: 'd', body })).toMatchObject({
      ok: false,
      reason: 'exists',
    });
    expect(
      await saveSkill(root, { name: 'demo', description: 'd', body: '# 新', overwrite: true })
    ).toMatchObject({ ok: true });

    const outside = await mkdtemp(join(tmpdir(), 'lane-outside-'));
    await mkdir(join(outside, 'ext'));
    await writeFile(join(outside, 'ext', 'SKILL.md'), '---\nname: ext\ndescription: e\n---\n外部');
    await symlink(join(outside, 'ext'), join(root, 'extlink'));
    expect(await saveSkill(root, { name: 'extlink', description: 'd', body })).toMatchObject({
      ok: false,
      reason: 'symlink',
    });

    await mkdir(join(root, 'filelink'));
    await symlink(join(outside, 'ext', 'SKILL.md'), join(root, 'filelink', 'SKILL.md'));
    expect(
      await saveSkill(root, { name: 'filelink', description: 'd', body, overwrite: true })
    ).toMatchObject({ ok: false, reason: 'symlink' });
  });

  it('skillInfo 返回 root 与 agentDesktopBin（不存在时 null）', async () => {
    const root = await mkdtemp(join(tmpdir(), 'lane-skills-'));
    expect(skillInfo(root)).toEqual({ root, agentDesktopBin: null });

    const bin = join(
      root,
      'agent-desktop',
      'bin',
      process.platform === 'win32' ? 'agent-desktop.exe' : 'agent-desktop'
    );
    await mkdir(join(root, 'agent-desktop', 'bin'), { recursive: true });
    await writeFile(bin, '');
    expect(skillInfo(root)).toEqual({ root, agentDesktopBin: bin });
  });
});

describe('技能路由', () => {
  async function start() {
    const root = await mkdtemp(join(tmpdir(), 'lane-'));
    const configPath = join(root, 'lane.json');
    await writeFile(configPath, '{}');
    const { token } = issueToken(60_000);
    const app = await createLaneServer({
      token,
      databasePath: join(root, 'kernel.db'),
      configPath,
      defaultLocation: root,
      skillsRoot: join(root, 'skills'),
    });
    const server = app.listen(0);
    await new Promise((r) => server.once('listening', r));
    const port = (server.address() as AddressInfo).port;
    return {
      server,
      token,
      root,
      baseUrl: `http://127.0.0.1:${port}`,
    };
  }

  it('GET 返回 root/agentDesktopBin，POST 保存并校验请求', async () => {
    const { server, token, root, baseUrl } = await start();
    const auth = { Authorization: `Bearer ${token}` };
    try {
      const list = await (await fetch(`${baseUrl}/v1/skills`, { headers: auth })).json();
      expect(list).toEqual({ data: [], root: join(root, 'skills'), agentDesktopBin: null });

      const saved = await (
        await fetch(`${baseUrl}/v1/skills`, {
          method: 'POST',
          headers: { ...auth, 'content-type': 'application/json' },
          body: JSON.stringify({ name: 'demo', description: '演示', body: '# Demo' }),
        })
      ).json();
      expect(saved).toEqual({ ok: true, path: join(root, 'skills', 'demo', 'SKILL.md') });

      const after = await (await fetch(`${baseUrl}/v1/skills`, { headers: auth })).json();
      expect(after.data).toEqual([{ id: 'demo', name: 'demo', description: '演示' }]);

      const invalid = await fetch(`${baseUrl}/v1/skills`, {
        method: 'POST',
        headers: { ...auth, 'content-type': 'application/json' },
        body: JSON.stringify({ name: 'demo' }),
      });
      expect(invalid.status).toBe(400);
    } finally {
      server.close();
    }
  });
});
