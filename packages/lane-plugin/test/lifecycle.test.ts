import { describe, expect, it, vi } from 'vitest';
import { isPluginLifecycle, pluginExportOf, runPluginSetup } from '../src/lifecycle';

describe('plugin lifecycle', () => {
  it('取出 default 导出并校验 setup', () => {
    const plugin = { setup() {} };
    expect(isPluginLifecycle(plugin)).toBe(true);
    expect(isPluginLifecycle({})).toBe(false);
    expect(isPluginLifecycle(42)).toBe(false);
    expect(pluginExportOf({ default: plugin })).toBe(plugin);
    expect(pluginExportOf(plugin)).toBe(plugin);
  });

  it('setup 成功后不撤销也不调用 dispose', () => {
    const dispose = vi.fn();
    const disposer = vi.fn();
    runPluginSetup({ setup: () => {}, disposers: [disposer], dispose });
    expect(disposer).not.toHaveBeenCalled();
    expect(dispose).not.toHaveBeenCalled();
  });

  it('setup 抛错时逆序撤销并调用 dispose，再抛出原错误', () => {
    const calls: string[] = [];
    const error = new Error('boom');
    expect(() =>
      runPluginSetup({
        setup: () => {
          throw error;
        },
        disposers: [() => calls.push('first'), () => calls.push('second')],
        dispose: () => calls.push('dispose'),
      })
    ).toThrow(error);
    expect(calls).toEqual(['second', 'first', 'dispose']);
  });

  it('异步 setup 视为不支持：撤销、dispose、记录 rejection 后抛出', async () => {
    const calls: string[] = [];
    const onAsyncError = vi.fn();
    const rejection = new Error('late');
    expect(() =>
      runPluginSetup({
        setup: () => Promise.reject(rejection),
        disposers: [() => calls.push('unwind')],
        dispose: () => calls.push('dispose'),
        onAsyncError,
      })
    ).toThrow('插件 setup 暂不支持异步');
    expect(calls).toEqual(['unwind', 'dispose']);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(onAsyncError).toHaveBeenCalledWith(rejection);
  });

  it('dispose 抛错不会覆盖 setup 错误', () => {
    const error = new Error('setup failed');
    expect(() =>
      runPluginSetup({
        setup: () => {
          throw error;
        },
        disposers: [],
        dispose: () => {
          throw new Error('dispose failed');
        },
      })
    ).toThrow(error);
  });
});
