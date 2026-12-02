import { afterEach, describe, expect, it, vi } from 'vitest';
import { mergeSessionPages, workspaceOf } from '@core/lib/workspaces';

describe('workspaceOf', () => {
  it('用目录末段作默认名，label 优先', () => {
    expect(workspaceOf('/a/b')).toEqual({ id: '/a/b', name: 'b', canonical: '/a/b' });
    expect(workspaceOf('/a/b', ' 项目 ')).toEqual({
      id: '/a/b',
      name: '项目',
      canonical: '/a/b',
    });
  });
});

describe('mergeSessionPages', () => {
  it('按 id 去重并保留旧顺序', () => {
    const a = { id: 'a', title: 'A', createdAt: 1, updatedAt: 1, location: '/w' };
    const b = { id: 'b', title: 'B', createdAt: 1, updatedAt: 1, location: '/w' };
    const c = { id: 'c', title: 'C', createdAt: 1, updatedAt: 1, location: '/w' };
    expect(mergeSessionPages([a, b], [b, c])).toEqual([a, b, c]);
  });
});

describe('store 工作区字段', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('默认包含 knownWorkspaces 与 workspaceLabels', async () => {
    vi.stubGlobal('localStorage', {
      getItem: () => null,
      setItem: () => {},
      removeItem: () => {},
    });
    vi.resetModules();
    const { useAppStore } = await import('@core/lib/store');
    expect(useAppStore.getState().knownWorkspaces).toEqual([]);
    expect(useAppStore.getState().workspaceLabels).toEqual({});
  });
});
