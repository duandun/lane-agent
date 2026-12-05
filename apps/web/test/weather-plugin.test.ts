import { describe, expect, it } from 'vitest';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createViewRegistry, resolveView } from '@core/lib/views';
import { loadViewPlugins } from '@core/lib/viewPlugins';

const rendererPath = fileURLToPath(
  new URL('../../../examples/weather-plugin/dist/renderer.js', import.meta.url)
);

const baseProps = {
  location: '北京',
  region: '北京市',
  country: '中国',
  temperature: 5.4,
  feelsLike: 2.9,
  humidity: 69,
  windSpeed: 2.1,
  isDay: true,
  high: 8,
  low: 3,
  condition: '晴',
  conditionKey: 'clear',
};

async function loadRenderer() {
  const registry = createViewRegistry();
  const { results } = await loadViewPlugins(
    [{ module: pathToFileURL(rendererPath).href, id: 'lane.example.weather' }],
    { registry }
  );
  expect(results).toEqual([
    {
      id: 'lane.example.weather',
      module: pathToFileURL(rendererPath).href,
      status: 'loaded',
    },
  ]);
  const definition = resolveView(registry, { kind: 'weather-card', version: 1, props: baseProps });
  if (!definition) throw new Error('缺少 weather-card');
  return definition;
}

function styleOf(definition: any, overrides: Record<string, unknown>) {
  const descriptor = { kind: 'weather-card', version: 1, props: { ...baseProps, ...overrides } };
  const element = definition.component({ descriptor, status: 'ok' });
  return element.props.style as { background: string; color: string };
}

describe('weather 示例插件渲染端', () => {
  it('按天气切换底色，雪天用深色文字', async () => {
    const definition = await loadRenderer();
    expect(definition.surface).toBe('card');

    const clear = styleOf(definition, {});
    const rain = styleOf(definition, { conditionKey: 'rain' });
    const snow = styleOf(definition, { conditionKey: 'snow' });
    const night = styleOf(definition, { isDay: false });

    expect(
      new Set([clear.background, rain.background, snow.background, night.background]).size
    ).toBe(4);
    expect(snow.color).toBe('#1f2a37');
    expect(rain.color).toBe('#fff');
  });

  it('props schema 拒绝缺少温度的数据', async () => {
    const definition = await loadRenderer();
    expect(definition.propsSchema?.safeParse(baseProps).success).toBe(true);
    expect(definition.propsSchema?.safeParse({ location: '北京' }).success).toBe(false);
  });
});
