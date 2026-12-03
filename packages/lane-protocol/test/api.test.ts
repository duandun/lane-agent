import { describe, expect, it } from 'vitest';
import {
  ConfigResponseSchema,
  ModelWriteSchema,
  SaveSkillResultSchema,
  FileListResponseSchema,
  InfoResponseSchema,
} from '../src/index';

describe('API DTO', () => {
  it('配置响应接受任意 JSON 对象', () => {
    expect(ConfigResponseSchema.parse({ config: { providers: {} } }).config).toEqual({
      providers: {},
    });
  });

  it('模型写入允许部分 provider/model 字段', () => {
    const parsed = ModelWriteSchema.parse({
      previousModelID: 'old',
      provider: { settings: { baseURL: 'https://x', apiKey: 'k' } },
      model: { capabilities: { input: ['text'] }, reasoningEffort: null },
    });
    expect(parsed.previousModelID).toBe('old');
  });

  it('技能保存结果区分成功与失败原因', () => {
    expect(SaveSkillResultSchema.parse({ ok: true, path: '/x' }).ok).toBe(true);
    expect(SaveSkillResultSchema.parse({ ok: false, reason: 'managed', message: 'x' }).ok).toBe(
      false
    );
  });

  it('文件列表与 info 形状固定', () => {
    expect(
      FileListResponseSchema.parse({ entries: [{ name: 'a', path: 'a', dir: false }] }).entries
    ).toHaveLength(1);
    expect(InfoResponseSchema.parse({ cwd: '/w', platform: 'darwin', arch: 'arm64' }).cwd).toBe(
      '/w'
    );
  });
});
