import { describe, expect, it } from 'vitest';
import { fileDiffView, terminalView, ViewDescriptorSchema } from '@lane/lane-protocol';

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

describe('fileDiffView presenter', () => {
  it('write 生成整文件新增，edit 生成替换前后的文本', () => {
    expect(fileDiffView('write', { path: 'a.txt', content: 'a' })).toEqual({
      kind: 'file-diff',
      version: 1,
      props: { path: 'a.txt', oldText: '', newText: 'a' },
    });
    expect(fileDiffView('edit', { path: 'a.txt', oldString: 'a', newString: 'b' })).toEqual({
      kind: 'file-diff',
      version: 1,
      props: { path: 'a.txt', oldText: 'a', newText: 'b' },
    });
  });

  it('没有内容、没有改动或非 write/edit 时返回 null', () => {
    expect(fileDiffView('write', { path: 'a.txt', content: '' })).toBeNull();
    expect(fileDiffView('edit', { path: 'a.txt', oldString: 'a', newString: 'a' })).toBeNull();
    expect(fileDiffView('read', { path: 'a.txt' })).toBeNull();
    expect(fileDiffView('write', null)).toBeNull();
  });
});

describe('terminalView presenter', () => {
  it('命令、stdout/stderr 和退出码原样进入 props', () => {
    expect(
      terminalView('bash', { command: 'echo hi' }, { code: 1, stdout: 'hi\n', stderr: 'err' })
    ).toEqual({
      kind: 'terminal',
      version: 1,
      props: { command: 'echo hi', stdout: 'hi\n', stderr: 'err', code: 1 },
    });
  });

  it('运行中没有输出时只带命令；非 bash 或缺命令返回 null', () => {
    expect(terminalView('bash', { command: 'ls' }, undefined)).toEqual({
      kind: 'terminal',
      version: 1,
      props: { command: 'ls' },
    });
    expect(terminalView('write', { command: 'ls' }, undefined)).toBeNull();
    expect(terminalView('bash', {}, undefined)).toBeNull();
  });
});
