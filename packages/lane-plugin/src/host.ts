import { runPluginSetup, type Disposer } from './lifecycle';
import {
  PLUGIN_API_VERSION,
  allowsCapability,
  satisfies,
  validateManifest,
  type PluginKind,
} from './manifest';
import {
  CAPABILITIES,
  CAPABILITY_KEYS,
  emptyRegistrations,
  labelOf,
  type CapabilityDefinition,
  type CapabilityKey,
  type PluginRegistryKey,
} from './capabilities';
import { mergePluginConfig, orderByDependencies } from './config';
import type { ViewSurface } from '@lane/lane-protocol';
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
  Registry,
  ToolRegistration,
  ToolRuntimeContext,
} from './types';

export type PluginLoadResult = { ok: true } | { ok: false; error: Error };

/** 插件在宿主里的状态。 */
export type PluginStatus = 'loaded' | 'failed';

/** 诊断快照里的单个插件。 */
export type PluginSnapshotEntry = {
  id: string;
  version: string;
  kinds: PluginKind[];
  status: PluginStatus;
  /** 加载失败原因；loaded 时没有。 */
  error?: string;
  /** 能力分组 → 已注册项名称。 */
  registrations: Record<string, string[]>;
  /** 视图元数据；没有视图时为空数组。 */
  views: Array<{ kind: string; version: number; surface: ViewSurface }>;
};

/** /v1/plugins 返回的诊断快照。 */
export type PluginSnapshot = {
  /** 宿主实现的插件 API 版本。 */
  apiVersion: string;
  /** 当前加载的 profile；手动逐个 load 时为 undefined。 */
  profile?: string;
  plugins: PluginSnapshotEntry[];
};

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

type Entry = {
  plugin: LanePlugin;
  status: PluginStatus;
  error?: Error;
  registrations: Record<CapabilityKey, unknown[]>;
  disposers: Disposer[];
  /** setup 是否真正执行过；校验失败的条目不应调用 dispose。 */
  setupAttempted: boolean;
  disposed: boolean;
};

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

  function disposePlugin(entry: Entry): void {
    if (!entry.setupAttempted || entry.disposed) return;
    entry.disposed = true;
    try {
      entry.plugin.dispose?.();
    } catch (error) {
      logger.error(`[plugin] ${entry.plugin.manifest.id} dispose 失败`, error);
    }
  }

  function removeEntry(id: string): void {
    const entry = entries.get(id);
    if (!entry) return;
    for (const dispose of entry.disposers.splice(0).reverse()) dispose();
    disposePlugin(entry);
    entries.delete(id);
  }

  function makeEntry(plugin: LanePlugin, status: PluginStatus, error?: Error): Entry {
    return {
      plugin,
      status,
      ...(error ? { error } : {}),
      registrations: emptyRegistrations(),
      disposers: [],
      setupAttempted: false,
      disposed: false,
    };
  }

  /** 六种能力唯一的注册路径：校验 → 唯一性 → 落库 → disposer。 */
  function register<T>(entry: Entry, key: CapabilityKey, item: T): Disposer {
    if (entry.status !== 'loaded' || entry.disposed) {
      throw new Error('插件已卸载，不能继续注册');
    }
    const definition = CAPABILITIES[key] as CapabilityDefinition<T>;
    const value = definition.validate ? definition.validate(item) : item;
    const uniqueOf = definition.unique;
    if (uniqueOf) {
      const unique = uniqueOf(value);
      const owner = [...entries.values()].find((other) =>
        (other.registrations[key] as T[]).some((existing) => uniqueOf(existing) === unique)
      );
      if (owner) throw new Error(`${definition.label}重复注册：${unique}`);
    }
    const items = entry.registrations[key] as T[];
    items.push(value);
    let active = true;
    const dispose = () => {
      if (!active) return;
      active = false;
      const index = items.indexOf(value);
      if (index >= 0) items.splice(index, 1);
      const disposerIndex = entry.disposers.indexOf(dispose);
      if (disposerIndex >= 0) entry.disposers.splice(disposerIndex, 1);
    };
    entry.disposers.push(dispose);
    return dispose;
  }

  function capabilityRegistry<T>(entry: Entry, key: CapabilityKey): Registry<T> {
    return {
      register: (item) => register(entry, key, item),
      list: () => [...(entry.registrations[key] as T[])],
    };
  }

  /** 未声明能力的注册表：注册时给出明确错误，列出为空。 */
  function denied<T>(pluginID: string, capability: PluginKind): Registry<T> {
    return {
      register: () => {
        throw new Error(`插件 ${pluginID} 未声明 ${capability} 能力，不能注册`);
      },
      list: () => [],
    };
  }

  function load(plugin: LanePlugin, config?: unknown): PluginLoadResult {
    const manifest = plugin.manifest;
    const existing = entries.get(manifest.id);
    if (existing?.status === 'loaded') return failure(`插件已加载：${manifest.id}`);
    // 失败条目允许重试；重试前先清掉上次残留。
    if (existing) removeEntry(manifest.id);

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
    const registries = Object.fromEntries(
      CAPABILITY_KEYS.map((key) => [
        (CAPABILITIES[key] as CapabilityDefinition<unknown>).contextKey,
        allow(key) ? capabilityRegistry(entry, key) : denied(manifest.id, key),
      ])
    ) as Record<PluginRegistryKey, Registry<unknown>>;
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
        dispose: () => disposePlugin(entry),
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
    removeEntry(id);
    emit('plugin/unloaded', id);
    return true;
  }

  function close(): void {
    for (const id of [...entries.keys()]) unload(id);
    listeners.clear();
  }

  function snapshot(): PluginSnapshot {
    const names = <T>(entry: Entry, key: CapabilityKey): string[] => {
      const definition = CAPABILITIES[key] as CapabilityDefinition<T>;
      return (entry.registrations[key] as T[]).map((item, index) =>
        definition.nameOf ? definition.nameOf(item) : labelOf(item, index)
      );
    };
    return {
      apiVersion: PLUGIN_API_VERSION,
      ...(currentProfile ? { profile: currentProfile } : {}),
      plugins: [...entries.values()].map((entry) => {
        const kinds = entry.plugin.manifest.kinds ?? [];
        return {
          id: entry.plugin.manifest.id,
          version: entry.plugin.manifest.version,
          kinds,
          status: entry.status,
          ...(entry.error ? { error: entry.error.message } : {}),
          registrations: Object.fromEntries(
            CAPABILITY_KEYS.map((key) => {
              const definition = CAPABILITIES[key] as CapabilityDefinition<unknown>;
              return [definition.contextKey, names(entry, key)];
            })
          ),
          views: (entry.registrations.view as KernelViewDefinition[]).map(
            ({ kind, version, surface }) => ({ kind, version, surface })
          ),
        };
      }),
    };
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
