import { describe, expect, it } from 'vitest';
import { normalizeBrowserURL } from '@core/lib/browserUrl';

describe('normalizeBrowserURL', () => {
  it('补全 http，保留 https，并正确处理 localhost:port', () => {
    expect(normalizeBrowserURL('example.com')).toBe('http://example.com/');
    expect(normalizeBrowserURL('https://example.com/a?b=1')).toBe('https://example.com/a?b=1');
    expect(normalizeBrowserURL('localhost:3000')).toBe('http://localhost:3000/');
    expect(normalizeBrowserURL('example.com:8080/path')).toBe('http://example.com:8080/path');
  });

  it('拒绝空值和非 http(s) 协议', () => {
    expect(normalizeBrowserURL('')).toBe('');
    expect(normalizeBrowserURL('javascript:alert(1)')).toBe('');
    expect(normalizeBrowserURL('file:///etc/passwd')).toBe('');
    expect(normalizeBrowserURL('ftp://example.com')).toBe('');
  });
});
