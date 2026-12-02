import { describe, expect, it } from 'vitest';
import { pairingActive } from '@core/lib/phone';

describe('pairingActive', () => {
  it('未过期返回 true，过期返回 false', () => {
    const pair = { code: '123456', url: '', qr: '', expiresAt: 2000 };
    expect(pairingActive(pair, 1999)).toBe(true);
    expect(pairingActive(pair, 2000)).toBe(false);
    expect(pairingActive(null, 1)).toBe(false);
  });
});
