import { describe, expect, it } from 'vitest';
import { browserWidthMax, clampBrowserWidth } from '@core/lib/browserLayout';

describe('clampBrowserWidth', () => {
  it('普通宽度保持不变', () => {
    expect(clampBrowserWidth(480, 1560)).toBe(480);
  });

  it('不超过窗口预留聊天空间后的上限', () => {
    expect(browserWidthMax(1560)).toBe(880);
    expect(clampBrowserWidth(1200, 1560)).toBe(880);
    expect(clampBrowserWidth(1200, 960)).toBe(280);
  });

  it('不低于最小宽度，也不超过绝对上限', () => {
    expect(clampBrowserWidth(120, 2000)).toBe(280);
    expect(clampBrowserWidth(1200, 4000)).toBe(900);
  });
});
