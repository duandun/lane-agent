import { describe, expect, it } from 'vitest';
import { addPluginEntry, mergePluginEntries, parseLaneConfigText } from '../src/register';

describe('plugin registration helpers', () => {
  it('mergePluginEntries 按 module 去重，后者覆盖并保留位置', () => {
    const base = [
      { module: '/a', id: 'a' },
      { module: '/b', id: 'b' },
    ];
    const extra = [
      { module: '/a', id: 'a2' },
      { module: '/c', id: 'c' },
    ];

    expect(mergePluginEntries(base, extra)).toEqual([
      { module: '/a', id: 'a2' },
      { module: '/b', id: 'b' },
      { module: '/c', id: 'c' },
    ]);
    expect(mergePluginEntries(undefined, undefined)).toBeUndefined();
  });

  it('addPluginEntry 保留其他配置并新增/覆盖条目', () => {
    const config = { entries: [{ module: '/a' }], config: { a: { x: 1 } } };
    const next = addPluginEntry(config, { module: '/b' });

    expect(next).toEqual({
      entries: [{ module: '/a' }, { module: '/b' }],
      config: { a: { x: 1 } },
    });
    expect(addPluginEntry(next, { module: '/a' }).entries).toEqual([
      { module: '/a' },
      { module: '/b' },
    ]);
    expect(config.entries).toHaveLength(1);
  });

  it('parseLaneConfigText 去 BOM 且要求根节点是对象', () => {
    expect(parseLaneConfigText('﻿{"a":1}')).toEqual({ a: 1 });
    expect(() => parseLaneConfigText('[]')).toThrow('根节点');
    expect(() => parseLaneConfigText('null')).toThrow('根节点');
    expect(() => parseLaneConfigText('{ bad')).toThrow();
  });
});
