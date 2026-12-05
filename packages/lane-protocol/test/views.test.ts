import { describe, expect, it } from 'vitest';
import { ViewDescriptorSchema, viewKey } from '@lane/lane-protocol';

describe('ViewDescriptorSchema', () => {
  it('接受 kind/version/props/actions', () => {
    const view = {
      kind: 'file-diff',
      version: 1,
      props: { path: 'a.txt', oldText: '', newText: 'a' },
      actions: [{ id: 'open', label: '打开' }],
    };
    expect(ViewDescriptorSchema.safeParse(view).success).toBe(true);
  });

  it('拒绝缺少 kind/version/props 或版本非正数', () => {
    expect(ViewDescriptorSchema.safeParse({ version: 1, props: {} }).success).toBe(false);
    expect(ViewDescriptorSchema.safeParse({ kind: 'file-diff', props: {} }).success).toBe(false);
    expect(ViewDescriptorSchema.safeParse({ kind: 'file-diff', version: 1 }).success).toBe(false);
    expect(
      ViewDescriptorSchema.safeParse({ kind: 'file-diff', version: 0, props: {} }).success
    ).toBe(false);
  });
});

describe('viewKey', () => {
  it('统一为 kind@version', () => {
    expect(viewKey('demo', 2)).toBe('demo@2');
  });
});
