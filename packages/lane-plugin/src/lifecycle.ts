/** 注册撤销函数；与内核 `Disposer` 同形。 */
export type Disposer = () => void;

/** 一个可被宿主加载的模块；setup 必须是同步的。 */
export type PluginLifecycle = {
  setup: (...args: never[]) => unknown;
  dispose?: () => void;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

/** 取出 ESM 默认导出；没有 default 时返回模块本身。 */
export function pluginExportOf(imported: unknown): unknown {
  return isRecord(imported) && 'default' in imported ? imported.default : imported;
}

/** 模块导出是否是可加载插件；内核和渲染端共用同一判定。 */
export function isPluginLifecycle(value: unknown): value is PluginLifecycle {
  return isRecord(value) && typeof value.setup === 'function';
}

export type PluginSetupInput = {
  /** 调用插件的 setup；参数由调用方绑定。 */
  setup: () => unknown;
  /** setup 期间注册的撤销函数；失败时逆序执行。 */
  disposers: Disposer[];
  /** 逆序撤销后调用插件自己的 dispose；异常会被吞掉。 */
  dispose: () => void;
  /** 插件返回 Promise 时，异步拒绝会交给它记录；随后仍按不支持处理。 */
  onAsyncError?: (error: unknown) => void;
};

/**
 * 跑同步 setup，并把失败回滚收在一个地方：
 * - setup 返回 thenable 视为不支持，挂上 rejection 处理后抛出；
 * - setup 抛错或返回 thenable 时，逆序撤销注册并调用 dispose，再抛出。
 */
export function runPluginSetup(input: PluginSetupInput): void {
  try {
    const result = input.setup();
    if (result && typeof (result as PromiseLike<unknown>).then === 'function') {
      // 宿主不支持异步 setup；先吞掉 rejection，避免 unhandled。
      void Promise.resolve(result).catch((error) => {
        try {
          input.onAsyncError?.(error);
        } catch {
          // 记录失败不再放大。
        }
      });
      throw new Error('插件 setup 暂不支持异步');
    }
  } catch (error) {
    for (const dispose of input.disposers.splice(0).reverse()) dispose();
    try {
      input.dispose();
    } catch {
      // 回滚时的清理错误不再放大。
    }
    throw error;
  }
}
