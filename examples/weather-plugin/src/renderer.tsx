/** @jsx api.React.createElement */
/** @jsxFrag api.React.Fragment */
import type { CSSProperties } from 'react';
import type { ViewPlugin, ViewPluginApi } from './api';

/** 白天按天气给渐变；夜间统一用深蓝，接近 Apple 天气的夜间配色。 */
const DAY_GRADIENTS: Record<string, string> = {
  clear: 'linear-gradient(160deg,#2f6fd0 0%,#5aa9ef 55%,#a8d8ff 100%)',
  partly: 'linear-gradient(160deg,#4a78b8 0%,#7fa8d9 60%,#b9d2ec 100%)',
  cloudy: 'linear-gradient(160deg,#5a6675 0%,#8696a8 60%,#b7c3d0 100%)',
  fog: 'linear-gradient(160deg,#6b7684 0%,#98a4b1 60%,#c9d2dc 100%)',
  drizzle: 'linear-gradient(160deg,#33506b 0%,#5b7c99 60%,#8ba9c2 100%)',
  rain: 'linear-gradient(160deg,#20364f 0%,#3a5a7a 55%,#5e809f 100%)',
  snow: 'linear-gradient(160deg,#7e93a8 0%,#afc4d6 55%,#e4eef7 100%)',
  thunder: 'linear-gradient(160deg,#1b2333 0%,#3c4a63 60%,#5d6e8a 100%)',
};
const NIGHT_GRADIENT = 'linear-gradient(160deg,#0b1b3a 0%,#1b3a6b 60%,#2b5797 100%)';

const ICONS: Record<string, string> = {
  clear: '☀️',
  partly: '⛅',
  cloudy: '☁️',
  fog: '🌫️',
  drizzle: '🌦️',
  rain: '🌧️',
  snow: '❄️',
  thunder: '⛈️',
};

const CARD: CSSProperties = {
  width: '100%',
  maxWidth: 520,
  borderRadius: 20,
  padding: '20px 22px',
  color: '#fff',
  boxShadow: '0 10px 30px rgba(0,0,0,0.18)',
  boxSizing: 'border-box',
};

function format(value: unknown, unit: string): string {
  return typeof value === 'number' && Number.isFinite(value) ? `${Math.round(value)}${unit}` : '--';
}

/**
 * 天气卡片的渲染端入口；不 import React/antd/zod，由宿主通过 api 注入。
 * 底色只由持久化 props 决定，刷新页面后重放结果一致。
 */
const plugin: ViewPlugin = {
  manifest: { id: 'lane.example.weather.view', version: '0.1.0', apiVersion: '1' },
  setup(api: ViewPluginApi) {
    api.register({
      kind: 'weather-card',
      version: 1,
      surface: 'card',
      propsSchema: api.zod.object({
        location: api.zod.string(),
        region: api.zod.string().optional(),
        country: api.zod.string().optional(),
        temperature: api.zod.number(),
        feelsLike: api.zod.number(),
        humidity: api.zod.number(),
        windSpeed: api.zod.number(),
        isDay: api.zod.boolean(),
        high: api.zod.number().optional(),
        low: api.zod.number().optional(),
        condition: api.zod.string(),
        conditionKey: api.zod.string(),
        observedAt: api.zod.string().optional(),
      }),
      render(props) {
        const key = String(props.conditionKey ?? 'cloudy');
        const isDay = props.isDay !== false;
        const snow = key === 'snow' && isDay;
        const subtitle = [props.region, props.country].filter(Boolean).join(' · ');
        const range =
          typeof props.high === 'number' && typeof props.low === 'number'
            ? `最高 ${Math.round(props.high)}°  最低 ${Math.round(props.low)}°`
            : '';

        return (
          <div
            style={{
              ...CARD,
              background: isDay ? (DAY_GRADIENTS[key] ?? DAY_GRADIENTS.cloudy) : NIGHT_GRADIENT,
              color: snow ? '#1f2a37' : '#fff',
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12 }}>
              <div style={{ minWidth: 0 }}>
                <div style={{ fontSize: 20, fontWeight: 600, lineHeight: 1.2 }}>
                  {String(props.location ?? '')}
                </div>
                {subtitle ? (
                  <div style={{ fontSize: 12, opacity: 0.8, marginTop: 2 }}>{subtitle}</div>
                ) : null}
              </div>
              <div style={{ fontSize: 30, lineHeight: 1 }}>
                {key === 'clear' && !isDay ? '🌙' : (ICONS[key] ?? '☁️')}
              </div>
            </div>

            <div style={{ fontSize: 56, fontWeight: 300, lineHeight: 1.1, marginTop: 8 }}>
              {format(props.temperature, '°')}
            </div>
            <div style={{ fontSize: 15, fontWeight: 500 }}>
              {String(props.condition ?? '')}
              {range ? ` · ${range}` : ''}
            </div>

            <div
              style={{
                display: 'flex',
                flexWrap: 'wrap',
                gap: '4px 16px',
                marginTop: 14,
                fontSize: 12,
                opacity: 0.9,
              }}
            >
              <span>体感 {format(props.feelsLike, '°')}</span>
              <span>湿度 {format(props.humidity, '%')}</span>
              <span>风速 {format(props.windSpeed, ' km/h')}</span>
            </div>
          </div>
        );
      },
    });
  },
};

export default plugin;
