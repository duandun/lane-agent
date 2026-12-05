import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PluginTool } from '@lane/lane-plugin';
import plugin, { weatherCondition } from '../../../examples/weather-plugin/src/plugin';

function loadPlugin() {
  const tools = new Map<string, { create: (context: { root: string }) => PluginTool }>();
  const views: Array<{ kind: string; version: number; surface: string }> = [];
  plugin.setup(
    {
      tools: {
        register: (tool: any) => {
          tools.set(tool.name, tool);
          return () => {};
        },
      },
      views: {
        register: (view: any) => {
          views.push(view);
          return () => {};
        },
      },
    } as any,
    undefined
  );
  return { tools, views };
}

describe('weather 示例插件', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('注册 weather 工具和 weather-card 视图', () => {
    const { tools, views } = loadPlugin();
    expect(tools.has('weather')).toBe(true);
    expect(views).toMatchObject([{ kind: 'weather-card', version: 1, surface: 'card' }]);
  });

  it('WMO code 映射到卡片分类', () => {
    expect(weatherCondition(0)).toEqual({ key: 'clear', label: '晴' });
    expect(weatherCondition(2).key).toBe('partly');
    expect(weatherCondition(3).key).toBe('cloudy');
    expect(weatherCondition(61).key).toBe('rain');
    expect(weatherCondition(71).key).toBe('snow');
    expect(weatherCondition(95).key).toBe('thunder');
    expect(weatherCondition(999).key).toBe('cloudy');
  });

  it('联网取回天气后生成卡片描述符', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValueOnce({
          ok: true,
          json: async () => ({
            results: [
              { name: '北京', latitude: 39.9, longitude: 116.4, country: '中国', admin1: '北京市' },
            ],
          }),
        })
        .mockResolvedValueOnce({
          ok: true,
          json: async () => ({
            current: {
              time: '2026-12-05T15:45',
              temperature_2m: 5.4,
              relative_humidity_2m: 69,
              apparent_temperature: 2.9,
              is_day: 1,
              weather_code: 61,
              wind_speed_10m: 2.1,
            },
            daily: { temperature_2m_max: [8.2], temperature_2m_min: [3.1] },
          }),
        })
    );

    const tool = loadPlugin().tools.get('weather')!.create({ root: '/tmp' });
    expect(tool.name).toBe('weather');
    const output = await tool.execute({ location: '北京' });
    expect(output).toMatchObject({
      location: '北京',
      region: '北京市',
      country: '中国',
      condition: '雨',
      conditionKey: 'rain',
      isDay: true,
      high: 8.2,
      low: 3.1,
      humidity: 69,
    });

    expect(tool.present?.({ location: '北京' }, output)).toEqual([
      { kind: 'weather-card', version: 1, props: output },
    ]);
    expect(tool.present?.({ location: '北京' }, undefined)).toEqual([]);
  });

  it('取不到城市时抛错，不产出卡片', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({ ok: true, json: async () => ({ results: [] }) })
    );
    const tool = loadPlugin().tools.get('weather')!.create({ root: '/tmp' });
    await expect(tool.execute({ location: '不存在的地方' })).rejects.toThrow('未找到城市');
  });
});
