import { runPluginSetup } from './lifecycle';
import { allowsCapability, satisfies, validateManifest, type PluginKind } from './manifest';
import { mergePluginConfig, orderByDependencies } from './config';
import { createRegistrations } from './registration';
import { makeEntry, type Entry } from './entry';
import { snapshotOf, type PluginSnapshot } from './diagnostics';
import type { CapabilityKey } from './capabilities';
import type { ApprovalPolicy, SkillSource } from './contracts';
import type { StorageProvider } from './storage';
import type {
  KernelViewDefinition,
  LanePlugin,
  Logger,
  ModelAdapter,
  PluginContext,
  PluginProfile,
  PluginTool,
  ProfileLoadOptions,
  ProfileLoadResult,
  ToolRegistration,
  ToolRuntimeContext,
} from './types';

export type PluginLoadResult = { ok: true } | { ok: false; error: Error };

/** 插件宿主；按 id 加载/卸载，支持诊断和按请求解析工具。 */
export type PluginHost = {
  /** 加载单个插件并校验 manifest/config/依赖；失败不会影响其他插件。 */
  load(plugin: LanePlugin, config?: unknown): PluginLoadResult;
  /** 按 profile 加载插件，配置按 base → profile → runtime 合并后校验。 */
  loadProfile(profile: PluginProfile, options?: ProfileLoadOptions): ProfileLoadResult;
  /** 只设置诊断用的当前 profile id，不加载插件。 */
  setProfile(id: string | undefined): void;
  /** 卸载插件并撤销它的全部注册；id 不存在时返回 false。 */
  unload(id: string): boolean;
  /** 关闭宿主：卸载全部插件并清空事件监听。 */
  close(): void;
  /** 只读诊断快照。 */
  snapshot(): PluginSnapshot;
  /** 按 root/session 解析所有已加载插件的工具。 */
  resolveTools(context: ToolRuntimeContext): Record<string, PluginTool>;
  /**
   * 跨插件的选择规则：
   * - tool / view：全部生效，重名或同 kind@version 在注册时报错；
   * - model：后加载的 adapter 优先；
   * - policy：同 id 后加载者覆盖，无匹配时退回首个策略；
   * - skill：首个注册的来源生效；
   * - storage：按配置选择一个，运行期不切换。
   */
  /** 已加载插件注册的模型适配器，按加载顺序返回。 */
  models(): ModelAdapter[];
  /** 按逆序尝试模型 adapter；后加载的插件优先。 */
  resolveModel<TEntry, TModel>(entry: TEntry, options: { dev?: boolean }): TModel | undefined;
  /** 是否有已加载 adapter 声明支持该目录条目。 */
  supportsModel<TEntry>(entry: TEntry): boolean;
  /** 已加载插件注册的权限策略，按加载顺序返回。 */
  policies(): ApprovalPolicy[];
  /** 按 id 取策略；同 id 以最后加载的为准，没有匹配时退回首个策略。 */
  policyFor(id: string): ApprovalPolicy | undefined;
  /** 已加载插件注册的视图定义，按加载顺序返回。 */
  views(): KernelViewDefinition[];
  /** 已加载插件注册的技能来源，按加载顺序返回。 */
  skills(): SkillSource[];
  /** 首个注册的技能来源。 */
  skillSource(): SkillSource | undefined;
  /** 已加载插件注册的存储提供者，按加载顺序返回。 */
  storageProviders(): StorageProvider[];
  /** 触发宿主事件；监听异常会被隔离。 */
  emit(name: string, ...args: unknown[]): void;
};

const defaultLogger: Logger = console;

type Handler = (...args: unknown[]) => void;

function failure(message: string): PluginLoadResult {
  return { ok: false, error: new Error(message) };
}

export function createPluginHost(options: { logger?: Logger } = {}): PluginHost {
  // 宿主日志出口；默认 console，测试可注入静默 logger。
  const logger = options.logger ?? defaultLogger;
  // 已加载/失败的插件条目，按插件 id 索引；失败条目保留用于诊断和重试。
  const entries = new Map<string, Entry>();
  // 事件名 → 监听器集合；注册时包一层 wrapper，卸载时按插件撤销。
  const listeners = new Map<string, Set<Handler>>();
  const registrations = createRegistrations(entries, logger);
  // 最近一次 loadProfile 的 id，供 /v1/plugins 诊断。
  let currentProfile: string | undefined;

  function emit(name: string, ...args: unknown[]): void {
    for (const handler of listeners.get(name) ?? []) {
      try {
        handler(...args);
      } catch (error) {
        logger.error(`[plugin] 事件 ${name} 监听失败`, error);
      }
    }
  }

  function load(plugin: LanePlugin, config?: unknown): PluginLoadResult {
    const manifest = plugin.manifest;
    const existing = entries.get(manifest.id);
    if (existing?.status === 'loaded') return failure(`插件已加载：${manifest.id}`);
    // 失败条目允许重试；重试前先清掉上次残留。
    if (existing) registrations.removeEntry(manifest.id);

    const invalid = validateManifest(manifest);
    if (invalid) {
      entries.set(manifest.id, makeEntry(plugin, 'failed', invalid));
      return { ok: false, error: invalid };
    }

    for (const [id, range] of Object.entries(manifest.dependencies ?? {})) {
      const dependency = entries.get(id);
      if (!dependency || dependency.status !== 'loaded') {
        const error = new Error(`缺少依赖插件：${id}`);
        entries.set(manifest.id, makeEntry(plugin, 'failed', error));
        return { ok: false, error };
      }
      if (!satisfies(dependency.plugin.manifest.version, range)) {
        const error = new Error(`依赖版本不满足：${id}@${range}`);
        entries.set(manifest.id, makeEntry(plugin, 'failed', error));
        return { ok: false, error };
      }
    }

    let resolvedConfig = config;
    if (manifest.configSchema) {
      const parsed = manifest.configSchema.safeParse(config ?? {});
      if (!parsed.success) {
        const error = new Error(`插件配置不合法：${manifest.id}`);
        entries.set(manifest.id, makeEntry(plugin, 'failed', error));
        return { ok: false, error };
      }
      resolvedConfig = parsed.data;
    }

    const entry = makeEntry(plugin, 'loaded');
    entries.set(manifest.id, entry);

    const kinds = manifest.kinds;
    const allow = (capability: PluginKind) => allowsCapability(kinds, capability);
    const registries = registrations.contextRegistries(entry, allow);
    const context = {
      ...registries,
      events: {
        on(name: string, handler: (...args: unknown[]) => void) {
          if (entry.status !== 'loaded' || entry.disposed) {
            throw new Error('插件已卸载，不能继续注册');
          }
          let set = listeners.get(name);
          if (!set) {
            set = new Set();
            listeners.set(name, set);
          }
          // 每个插件注册独立 wrapper，避免两个插件共用同一函数时互相删除。
          const registered = (...args: unknown[]) => handler(...args);
          set.add(registered);
          let active = true;
          const dispose = () => {
            if (!active) return;
            active = false;
            set!.delete(registered);
            const index = entry.disposers.indexOf(dispose);
            if (index >= 0) entry.disposers.splice(index, 1);
          };
          entry.disposers.push(dispose);
          return dispose;
        },
      },
      config: resolvedConfig,
      logger,
      permissions: manifest.permissions ?? [],
    } as unknown as PluginContext;

    entry.setupAttempted = true;
    try {
      runPluginSetup({
        setup: () => plugin.setup(context, resolvedConfig),
        disposers: entry.disposers,
        dispose: () => registrations.disposePlugin(entry),
        onAsyncError: (error) => {
          logger.error(`[plugin] ${manifest.id} 异步 setup 失败`, error);
        },
      });
      emit('plugin/loaded', manifest.id);
      return { ok: true };
    } catch (cause) {
      const error = cause instanceof Error ? cause : new Error(String(cause));
      entry.status = 'failed';
      entry.error = error;
      logger.error(`[plugin] ${manifest.id} 加载失败`, error);
      emit('plugin/failed', manifest.id, error);
      return { ok: false, error };
    }
  }

  /**
   * 按 profile 加载：配置按 base（全局+项目）→ profile → runtime 合并，
   * 每个插件用合并后的配置走 load()；依赖在批次内做稳定拓扑排序。
   */
  function loadProfile(
    profile: PluginProfile,
    options: ProfileLoadOptions = {}
  ): ProfileLoadResult {
    currentProfile = profile.id;
    const config = mergePluginConfig(options.config, profile.config, options.runtime);
    const nodes = profile.plugins.map((plugin, index) => ({
      index,
      plugin,
      manifest: plugin.manifest,
    }));
    const outcomes: Array<PluginLoadResult | undefined> = new Array(nodes.length);
    for (const node of orderByDependencies(nodes)) {
      outcomes[node.index] = load(node.plugin, config[node.plugin.manifest.id]);
    }
    const result: ProfileLoadResult = { profile: profile.id, loaded: [], failed: [] };
    for (const [index, plugin] of profile.plugins.entries()) {
      const outcome = outcomes[index];
      if (outcome?.ok) result.loaded.push(plugin.manifest.id);
      else
        result.failed.push({
          id: plugin.manifest.id,
          error: outcome?.error ?? new Error('插件未加载'),
        });
    }
    return result;
  }

  function setProfile(id: string | undefined): void {
    currentProfile = id;
  }

  function unload(id: string): boolean {
    if (!entries.has(id)) return false;
    registrations.removeEntry(id);
    emit('plugin/unloaded', id);
    return true;
  }

  function close(): void {
    for (const id of [...entries.keys()]) unload(id);
    listeners.clear();
  }

  function snapshot(): PluginSnapshot {
    return snapshotOf(entries.values(), currentProfile);
  }

  function resolveTools(context: ToolRuntimeContext): Record<string, PluginTool> {
    const resolved: Record<string, PluginTool> = {};
    for (const entry of entries.values()) {
      if (entry.status !== 'loaded') continue;
      for (const registration of entry.registrations.tool as ToolRegistration[]) {
        try {
          const tool = registration.create(context);
          if (tool) resolved[registration.name] = tool;
        } catch (error) {
          logger.error(
            `[plugin] ${entry.plugin.manifest.id} 工具 ${registration.name} 创建失败`,
            error
          );
        }
      }
    }
    return resolved;
  }

  function list<T>(key: CapabilityKey): T[] {
    return [...entries.values()]
      .filter((entry) => entry.status === 'loaded')
      .flatMap((entry) => entry.registrations[key] as T[]);
  }

  function models(): ModelAdapter[] {
    return list<ModelAdapter>('model');
  }

  /** 后加载且声明 supports 的 adapter 优先；与 models() 的加载顺序相反。 */
  function resolveModel<TEntry, TModel>(
    entry: TEntry,
    options: { dev?: boolean }
  ): TModel | undefined {
    const adapters = models() as Array<ModelAdapter<TEntry, TModel>>;
    for (let i = adapters.length - 1; i >= 0; i--) {
      if (!adapters[i].supports(entry)) continue;
      const model = adapters[i].create(entry, options);
      if (model) return model;
    }
    return undefined;
  }

  function supportsModel<TEntry>(entry: TEntry): boolean {
    return models().some((adapter) => adapter.supports(entry));
  }

  function policies(): ApprovalPolicy[] {
    return list<ApprovalPolicy>('policy');
  }

  /** 同 id 后加载者覆盖；没有匹配时退回首个策略。 */
  function policyFor(id: string): ApprovalPolicy | undefined {
    const list = policies();
    for (let i = list.length - 1; i >= 0; i--) {
      if (list[i].id === id) return list[i];
    }
    return list[0];
  }

  function views(): KernelViewDefinition[] {
    return list<KernelViewDefinition>('view');
  }

  function skills(): SkillSource[] {
    return list<SkillSource>('skill-source');
  }

  /** 首个注册的技能来源生效；内置本地来源通常最先加载。 */
  function skillSource(): SkillSource | undefined {
    return skills()[0];
  }

  function storageProviders(): StorageProvider[] {
    return list<StorageProvider>('storage');
  }

  return {
    load,
    loadProfile,
    setProfile,
    unload,
    close,
    snapshot,
    resolveTools,
    models,
    resolveModel,
    supportsModel,
    policies,
    policyFor,
    views,
    skills,
    skillSource,
    storageProviders,
    emit,
  };
}
