import { z } from 'zod';
import type { LanePlugin } from '@lane/lane-plugin';

/** Open-Meteo 无需 API key；城市名先走地理编码，再取当前天气。 */
const GEO_URL = 'https://geocoding-api.open-meteo.com/v1/search';
const FORECAST_URL = 'https://api.open-meteo.com/v1/forecast';

const WeatherInput = z.object({
  location: z.string().min(1).describe('城市名，例如 北京 / Tokyo'),
});

/** 落库的卡片 props；渲染端按 conditionKey + isDay 选底色。 */
export const WeatherCardProps = z.object({
  location: z.string(),
  region: z.string().optional(),
  country: z.string().optional(),
  temperature: z.number(),
  feelsLike: z.number(),
  humidity: z.number(),
  windSpeed: z.number(),
  isDay: z.boolean(),
  high: z.number().optional(),
  low: z.number().optional(),
  condition: z.string(),
  conditionKey: z.enum(['clear', 'partly', 'cloudy', 'fog', 'drizzle', 'rain', 'snow', 'thunder']),
  observedAt: z.string().optional(),
});
export type WeatherCardProps = z.infer<typeof WeatherCardProps>;

type ConditionKey = WeatherCardProps['conditionKey'];

/** WMO weather code → 卡片分类 + 中文描述；未知码按阴天处理。 */
export function weatherCondition(code: number): { key: ConditionKey; label: string } {
  if (code === 0) return { key: 'clear', label: '晴' };
  if (code === 1 || code === 2) return { key: 'partly', label: '多云' };
  if (code === 3) return { key: 'cloudy', label: '阴' };
  if (code === 45 || code === 48) return { key: 'fog', label: '雾' };
  if (code >= 51 && code <= 57) return { key: 'drizzle', label: '毛毛雨' };
  if (code >= 61 && code <= 67) return { key: 'rain', label: '雨' };
  if (code >= 71 && code <= 77) return { key: 'snow', label: '雪' };
  if (code >= 80 && code <= 82) return { key: 'rain', label: '阵雨' };
  if (code === 85 || code === 86) return { key: 'snow', label: '阵雪' };
  if (code >= 95 && code <= 99) return { key: 'thunder', label: '雷雨' };
  return { key: 'cloudy', label: '阴' };
}

type GeoPlace = {
  name: string;
  latitude: number;
  longitude: number;
  country?: string;
  admin1?: string;
};

type Forecast = {
  current?: {
    time?: string;
    temperature_2m?: number;
    relative_humidity_2m?: number;
    apparent_temperature?: number;
    is_day?: number;
    weather_code?: number;
    wind_speed_10m?: number;
  };
  daily?: { temperature_2m_max?: number[]; temperature_2m_min?: number[] };
};

async function getJson<T>(url: string, signal?: AbortSignal): Promise<T> {
  const timeout = AbortSignal.timeout(15_000);
  const response = await fetch(url, {
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  });
  if (!response.ok) throw new Error(`天气服务返回 HTTP ${response.status}`);
  return (await response.json()) as T;
}

/** 示例插件：注册 weather 工具和 weather-card 视图，渲染组件在 renderer.tsx。 */
const plugin: LanePlugin = {
  manifest: {
    id: 'lane.example.weather',
    version: '0.1.0',
    apiVersion: '1',
    kinds: ['tool', 'view', 'domain'],
    renderer: './renderer.js',
    permissions: ['net'],
  },
  setup(ctx) {
    ctx.views.register({
      kind: 'weather-card',
      version: 1,
      surface: 'card',
      propsSchema: WeatherCardProps,
    });

    ctx.tools.register({
      name: 'weather',
      create: () => ({
        name: 'weather',
        description:
          'Get the current weather for a city from Open-Meteo and show a weather card. Use this instead of web_search for weather questions; accepts city names in any language.',
        schema: WeatherInput,
        requiresPermission: false,
        // 卡片已经展示全部信息，本轮到此为止，不产生重复的文字回答。
        endsTurn: true,
        async execute(raw, toolCtx) {
          const { location } = WeatherInput.parse(raw);
          const geo = await getJson<{ results?: GeoPlace[] }>(
            `${GEO_URL}?name=${encodeURIComponent(location)}&count=1&language=zh&format=json`,
            toolCtx?.abortSignal
          );
          const place = geo.results?.[0];
          if (!place) throw new Error(`未找到城市：${location}`);

          const forecast = await getJson<Forecast>(
            `${FORECAST_URL}?latitude=${place.latitude}&longitude=${place.longitude}` +
              '&current=temperature_2m,relative_humidity_2m,apparent_temperature,is_day,weather_code,wind_speed_10m' +
              '&daily=temperature_2m_max,temperature_2m_min&forecast_days=1&timezone=auto',
            toolCtx?.abortSignal
          );
          const current = forecast.current;
          if (typeof current?.weather_code !== 'number') {
            throw new Error('天气服务没有返回当前天气');
          }

          const condition = weatherCondition(current.weather_code);
          const high = forecast.daily?.temperature_2m_max?.[0];
          const low = forecast.daily?.temperature_2m_min?.[0];
          return {
            location: place.name,
            ...(place.admin1 ? { region: place.admin1 } : {}),
            ...(place.country ? { country: place.country } : {}),
            temperature: current.temperature_2m ?? 0,
            feelsLike: current.apparent_temperature ?? current.temperature_2m ?? 0,
            humidity: current.relative_humidity_2m ?? 0,
            windSpeed: current.wind_speed_10m ?? 0,
            isDay: current.is_day !== 0,
            ...(typeof high === 'number' ? { high } : {}),
            ...(typeof low === 'number' ? { low } : {}),
            condition: condition.label,
            conditionKey: condition.key,
            ...(current.time ? { observedAt: current.time } : {}),
          };
        },
        present(_input, output) {
          const parsed = WeatherCardProps.safeParse(output);
          if (!parsed.success) return [];
          return [{ kind: 'weather-card', version: 1, props: { ...parsed.data } }];
        },
      }),
    });
  },
};

export default plugin;
