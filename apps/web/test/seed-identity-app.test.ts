import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Client } from '@core/lib/client';

describe('seedLaneIdentity（桌面端）', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  it('身份文件交给 app 数据目录，绝对路径写入 app 级配置的 instructions', async () => {
    const calls: string[] = [];
    let config = '';
    vi.stubGlobal('window', {
      appBridge: {
        opencodeConfig: {
          read: async () => config,
          write: async (text: string) => {
            calls.push('config:write');
            config = text;
          },
          ensureIdentity: async (content: string) => {
            calls.push(`identity:${content.includes('Lane')}`);
            return '/data/lane-identity.md';
          },
        },
      },
    });
    vi.resetModules();

    const { seedLaneIdentity } = await import('@core/lib/opencodeConfig');
    await seedLaneIdentity({} as Client, '/work');

    expect(calls).toEqual(['identity:true', 'config:write']);
    expect(JSON.parse(config).instructions).toEqual(['/data/lane-identity.md']);
  });
});
