import { useEffect, useId, useState } from 'react';

const THINKING_TEXTS = ['正在思考'];

/**
 * 参考 21st.dev/edwinvakayil 的 thinking-indicator：sparkle 依次融化成两个
 * 不规则圆、再回到星形，同时整体旋转和呼吸；右上角的小星星在中途亮起。
 * 原组件用 framer-motion，这里用 SVG SMIL，不引入依赖。
 */
const SPARKLE =
  'M 12 3 C 12.9 7.4 16.6 11.1 21 12 C 16.6 12.9 12.9 16.6 12 21 C 11.1 16.6 7.4 12.9 3 12 C 7.4 11.1 11.1 7.4 12 3 Z';
const BLOB_A =
  'M 12 4.2 C 16.8 3.4 20.6 7.2 19.8 12 C 20.6 16.4 16.4 20.6 12 19.8 C 7.8 20.6 3.4 16.8 4.2 12 C 3.4 7.6 7.2 3.4 12 4.2 Z';
const CIRCLE =
  'M 12 5 C 15.87 5 19 8.13 19 12 C 19 15.87 15.87 19 12 19 C 8.13 19 5 15.87 5 12 C 5 8.13 8.13 5 12 5 Z';
const BLOB_B =
  'M 12 3.6 C 16.4 4.6 18.6 8 19.2 12 C 18.6 16.2 16.2 19.4 12 20.4 C 8 19.4 5.2 16.4 4.8 12 C 5.4 7.8 7.6 4.4 12 3.6 Z';
const TWINKLE =
  'M 19 2.5 C 19.18 4.32 19.68 4.82 21.5 5 C 19.68 5.18 19.18 5.68 19 7.5 C 18.82 5.68 18.32 5.18 16.5 5 C 18.32 4.82 18.82 4.32 19 2.5 Z';
const GLYPH_KEY_TIMES = '0;0.3;0.5;0.7;1';
const GLYPH_KEY_SPLINES = '0.42 0 0.58 1;0.42 0 0.58 1;0.42 0 0.58 1;0.42 0 0.58 1';

const prefersReducedMotion = () =>
  typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

function ThinkingGlyph() {
  const gradientId = `thinking-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const reduced = prefersReducedMotion();

  return (
    <svg
      aria-hidden="true"
      className="h-[1.1em] w-[1.1em] shrink-0"
      fill="none"
      viewBox="0 0 24 24"
    >
      <defs>
        <linearGradient
          id={gradientId}
          gradientUnits="userSpaceOnUse"
          x1="5"
          x2="20"
          y1="4"
          y2="20"
        >
          <stop offset="0" stopColor="currentColor" stopOpacity="1" />
          <stop offset="1" stopColor="currentColor" stopOpacity="0.4" />
        </linearGradient>
      </defs>
      {reduced ? (
        <>
          <path d={SPARKLE} fill={`url(#${gradientId})`} />
          <path d={TWINKLE} fill="currentColor" opacity={0.5} />
        </>
      ) : (
        <>
          <g>
            <animateTransform
              attributeName="transform"
              type="rotate"
              from="0 12 12"
              to="360 12 12"
              dur="4s"
              repeatCount="indefinite"
            />
            <g transform="translate(12 12)">
              <g>
                <animateTransform
                  attributeName="transform"
                  type="scale"
                  values="1;0.9;0.78;0.9;1"
                  keyTimes={GLYPH_KEY_TIMES}
                  calcMode="spline"
                  keySplines={GLYPH_KEY_SPLINES}
                  dur="4s"
                  repeatCount="indefinite"
                />
                <g transform="translate(-12 -12)">
                  <path d={SPARKLE} fill={`url(#${gradientId})`}>
                    <animate
                      attributeName="d"
                      values={`${SPARKLE};${BLOB_A};${CIRCLE};${BLOB_B};${SPARKLE}`}
                      keyTimes={GLYPH_KEY_TIMES}
                      calcMode="spline"
                      keySplines={GLYPH_KEY_SPLINES}
                      dur="4s"
                      repeatCount="indefinite"
                    />
                  </path>
                </g>
              </g>
            </g>
          </g>
          <g>
            <animateTransform
              attributeName="transform"
              type="rotate"
              values="0 19 5;45 19 5;90 19 5;135 19 5;180 19 5"
              keyTimes={GLYPH_KEY_TIMES}
              dur="4s"
              repeatCount="indefinite"
            />
            <path d={TWINKLE} fill="currentColor">
              <animate
                attributeName="opacity"
                values="0;0;1;0;0"
                keyTimes={GLYPH_KEY_TIMES}
                dur="4s"
                repeatCount="indefinite"
              />
            </path>
          </g>
        </>
      )}
    </svg>
  );
}

/** 生成前的等待提示：morphing sparkle + 轮换短句，替代三点省略号。 */
export default function ThinkingText() {
  const [index, setIndex] = useState(0);
  const reduced = prefersReducedMotion();

  useEffect(() => {
    if (reduced) return;
    const timer = window.setInterval(
      () => setIndex((current) => (current + 1) % THINKING_TEXTS.length),
      1800
    );
    return () => window.clearInterval(timer);
  }, [reduced]);

  return (
    <span className="thinking-text inline-flex items-center gap-1.5 text-[13px] text-(--muted) opacity-70">
      <ThinkingGlyph />
      <span key={index} className="inline-block">
        {THINKING_TEXTS[reduced ? 0 : index]}
      </span>
    </span>
  );
}
