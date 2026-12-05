import { dirname, isAbsolute, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { z } from 'zod';
import {
  viewKey,
  type LaneForm,
  type LaneFormAnswer,
  type ViewDescriptor,
} from '@lane/lane-protocol';
import { isPluginLifecycle, pluginExportOf, runPluginSetup, type Disposer } from './lifecycle';
import type { StorageProvider } from './storage';

export * from './storage';
export * from './contracts';
export * from './register';
export type { Disposer } from './lifecycle';

import type { ApprovalPolicy, SkillSource } from './contracts';
import { ApprovalPolicySchema, SkillSourceSchema } from './contracts';

/** 宿主支持的插件 API 主版本；manifest 必须与它一致。 */
export const PLUGIN_API_VERSION = '1';

/** 插件可以声明的能力权限；目前只做校验和展示，尚未在调用时强制。 */
export const PermissionSchema = z.enum([
  'fs.read',
  'fs.write',
  'shell',
  'net',
  'credentials',
  'payment',
]);
export type Permission = z.infer<typeof PermissionSchema>;

/**
 * 插件类型，决定它能注册哪种能力。
 * - tool：工具，可实现 present() 产出视图描述符
 * - model：模型适配器
 * - view：视图注册（注册表已预留，宿主尚未消费）
 * - policy：权限策略
 * - skill-source：技能来源
 * - storage：存储 provider
 * - domain：领域能力（预留）
 */
export const PluginKindSchema = z.enum([
  'tool',
  'model',
  'view',
  'policy',
  'skill-source',
  'storage',
  'domain',
]);
export type PluginKind = z.infer<typeof PluginKindSchema>;

const ID_PATTERN = /^[a-z0-9][a-z0-9._-]*$/;
const VERSION_PATTERN = /^\d+\.\d+\.\d+$/;
const RANGE_PATTERN = /^(\*|(\^|~|=)?\d+\.\d+\.\d+)$/;

/** 插件 manifest 的运行时校验；类型由 schema 推导。 */
export const PluginManifestSchema = z.object({
  /** 全局唯一 id，只允许小写字母、数字、点、下划线、短横线。 */
  id: z.string().regex(ID_PATTERN, '插件 id 不合法'),
  /** 插件自身版本，x.y.z，用于依赖范围判断。 */
  version: z.string().regex(VERSION_PATTERN, '插件版本不是 x.y.z'),
  /** 宿主插件 API 主版本；不匹配时拒绝加载。 */
  apiVersion: z.string(),
  /** 插件声明的一个或多个能力，至少一个。 */
  kinds: z.array(PluginKindSchema).min(1),
  /** 渲染端 ESM 入口；本地模块的相对路径按模块文件目录解析，包名来源按加载基准目录。 */
  renderer: z.string().optional(),
  /** 插件声明的能力权限。 */
  permissions: z.array(PermissionSchema).optional(),
  /** 插件配置的 zod schema；加载时用它校验 config。 */
  configSchema: z
    .custom<z.ZodType>(
      (value) => typeof (value as { safeParse?: unknown } | null)?.safeParse === 'function',
      'configSchema 必须是 zod schema'
    )
    .optional(),
  /** 依赖的插件 id 和 semver 范围（支持 * / 精确 / ^ / ~）。 */
  dependencies: z.record(z.string(), z.string()).optional(),
});
export type PluginManifest = z.infer<typeof PluginManifestSchema>;

/** domain 插件允许组合的能力；它本身不是注册表。 */
const DOMAIN_CAPABILITIES: PluginKind[] = ['tool', 'view', 'policy', 'skill-source'];

/** 判断插件是否允许使用某项能力。 */
export function allowsCapability(kinds: PluginKind[], capability: PluginKind): boolean {
  return (
    kinds.includes(capability) ||
    (kinds.includes('domain') && DOMAIN_CAPABILITIES.includes(capability))
  );
}

/** 插件日志出口；宿主默认用 console。 */
export type Logger = {
  debug(...args: unknown[]): void;
  info(...args: unknown[]): void;
  warn(...args: unknown[]): void;
  error(...args: unknown[]): void;
};

/** 工具执行上下文；与内核 KernelTool 的形状一致。 */
export type ToolContext = {
  /** 当前工具调用 id；question 等工具需要。 */
  toolCallId?: string;
  /** 调用方取消信号；长任务应透传。 */
  abortSignal?: AbortSignal;
};

/** 工具统一形状：schema 供模型生成参数，execute 接收已解析的参数。 */
export type PluginTool = {
  /** 工具名，会被模型看到；同一宿主内全局唯一。 */
  name: string;
  /** 给模型看的工具说明。 */
  description: string;
  /** 输入参数的 zod schema，宿主/内核负责校验。 */
  schema: z.ZodType;
  /** 是否需要在执行前进入用户审批。 */
  requiresPermission: boolean;
  /**
   * 调用后结束本轮：工具结果落库后不再让模型写收尾文本。
   * 适合用卡片直接交付结果、不需要模型复述的工具。
   */
  endsTurn?: boolean;
  /**
   * 纯 presenter：把一次调用的输入/输出转成视图描述符，随消息持久化供重放。
   * 不得做 I/O 或读取实时会话状态。
   */
  present?(input: unknown, output: unknown): ViewDescriptor[] | undefined;
  /** 执行工具；抛错会变成一次失败的 tool result。 */
  execute(input: unknown, ctx?: ToolContext): Promise<unknown>;
};

/** 向用户提问的回调；由内核注入，表单形状来自 lane-protocol。 */
export type AskForm = (
  form: LaneForm,
  ctx: { formID: string; signal?: AbortSignal }
) => Promise<LaneFormAnswer>;

/** 每次解析工具时的运行上下文；工具工厂按 root/session 创建实际工具。 */
export type ToolRuntimeContext = {
  /** 当前工作区根目录。 */
  root: string;
  /** 当前会话 id；按会话变化的工具会用到。 */
  sessionID?: string;
  /** 本轮 Exa API key；没有时工具应回退到环境变量/匿名层。 */
  webSearchKey?: string;
  /** 本轮 DeepSeek Search API key；仅在模型属于官方 DeepSeek provider 时提供。 */
  deepseekSearchKey?: string;
  /** question 表单工具使用的回调。 */
  askForm?: AskForm;
};

/** 模型适配器：把目录条目转换成供应商模型；支持判断用于模型列表过滤。 */
export type ModelAdapter<TEntry = unknown, TModel = unknown> = {
  /** adapter id，例如 openai-compatible。 */
  id: string;
  /** 是否支持该目录条目。 */
  supports(entry: TEntry): boolean;
  /** 创建模型；无法创建时返回 undefined。 */
  create(entry: TEntry, options: { dev?: boolean }): TModel | undefined;
};

/** 一次工具注册：宿主按运行时上下文调用 create 得到实际工具。 */
export type ToolRegistration = {
  /** 注册名，必须与 create 返回的工具 name 一致。 */
  name: string;
  /** 返回 undefined 表示当前上下文不提供该工具（例如没有表单回调时的 question）。 */
  create(context: ToolRuntimeContext): PluginTool | undefined;
};

/** 视图放置位置：独立卡片或活动组内容。 */
export type ViewSurface = 'card' | 'activity';

/** 内核侧视图定义：只描述数据和放置，不包含渲染组件。 */
export type KernelViewDefinition = {
  kind: string;
  version: number;
  surface: ViewSurface;
  /** 校验持久化描述符的 props。 */
  propsSchema: z.ZodType;
};

/** 一种能力的注册表；register 返回撤销函数。 */
type Registry<T> = {
  register(item: T): Disposer;
  list(): T[];
};

/** 插件在 setup 期间拿到的宿主上下文；未在 manifest.kinds 声明的能力注册表会在注册时报错。 */
export type PluginContext = {
  /** 工具注册表；工具名在同一宿主内唯一。 */
  tools: Registry<ToolRegistration>;
  /** 模型适配器注册表。 */
  models: Registry<ModelAdapter>;
  /** 视图定义注册表；只有声明 view 能力的插件可用。 */
  views: Registry<KernelViewDefinition>;
  /** 权限策略注册表；注册时校验形状。 */
  policy: Registry<ApprovalPolicy>;
  /** 技能来源注册表；注册时校验形状。 */
  skills: Registry<SkillSource>;
  /** 存储提供者注册表；同一宿主可注册多个，启动时选择一个。 */
  storage: Registry<StorageProvider>;
  /** 宿主事件总线；监听会随插件卸载撤销。 */
  events: {
    on(name: string, handler: (...args: unknown[]) => void): Disposer;
  };
  /** 按 manifest.configSchema 校验后的配置。 */
  config: unknown;
  /** 插件日志出口。 */
  logger: Logger;
  /** manifest 声明的权限副本。 */
  permissions: readonly Permission[];
};

/** 一个可加载的 Lane 插件。 */
export type LanePlugin = {
  /** 插件元数据和能力声明。 */
  manifest: PluginManifest;
  /** 注册能力；setup 必须同步，返回 Promise 会被拒绝并回滚。 */
  setup(ctx: PluginContext, config: unknown): void;
  /** 卸载时清理插件自身资源；宿主的注册会先撤销。 */
  dispose?(): void;
};

/** 一个运行组合：按声明顺序加载的插件和它们的配置覆盖层。 */
export type PluginProfile = {
  /** profile id，例如 desktop-local / headless / test。 */
  id: string;
  plugins: LanePlugin[];
  /** 按插件 id 的配置覆盖；加载时按 manifest schema 校验。 */
  config?: Record<string, unknown>;
  /** 该 profile 选择的存储提供者 id；不配时用配置或 SQLite。 */
  storage?: string;
};

/** loadProfile 的结果；单个插件失败不影响其他插件。 */
export type ProfileLoadResult = {
  profile: string;
  loaded: string[];
  failed: Array<{ id: string; error: Error }>;
};

export type ProfileLoadOptions = {
  /** 全局与项目配置合并后的插件配置，优先级低于 profile。 */
  config?: Record<string, unknown>;
  /** 运行时 patch，优先级最高。 */
  runtime?: Record<string, unknown>;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

/** 按插件 id 逐层覆盖；插件配置是一层对象，同名键后者覆盖前者。 */
export function mergePluginConfig(
  ...layers: Array<Record<string, unknown> | undefined>
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const layer of layers) {
    if (!layer) continue;
    for (const [id, value] of Object.entries(layer)) {
      out[id] = isRecord(out[id]) && isRecord(value) ? { ...out[id], ...value } : value;
    }
  }
  return out;
}

/** load 的结果；失败时 error 带可读原因。 */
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

/** 启动期插件来源：内存实例或可信本地模块。 */
export type PluginSource =
  | { type: 'instance'; plugin: LanePlugin; config?: unknown }
  | { type: 'module'; module: string; id?: string };

/** 每个来源的加载结果，供诊断。 */
export type PluginSourceResult = {
  id?: string;
  module: string;
  renderer?: string;
  status: PluginStatus;
  error?: string;
};

export type LoadPluginsOptions = {
  /** 全局 + 项目合并后的插件配置。 */
  config?: Record<string, unknown>;
  /** profile 配置覆盖。 */
  profileConfig?: Record<string, unknown>;
  /** 运行时 patch，优先级最高。 */
  runtime?: Record<string, unknown>;
  /** 相对模块路径的基准目录；默认 process.cwd()。 */
  baseDir?: string;
  /** 诊断用的当前 profile id。 */
  profile?: string;
};

const defaultLogger: Logger = console;

/** 每种能力注册项的运行时类型；也是注册表的唯一键集合。 */
type CapabilityTypes = {
  tool: ToolRegistration;
  model: ModelAdapter;
  view: KernelViewDefinition;
  policy: ApprovalPolicy;
  'skill-source': SkillSource;
  storage: StorageProvider;
};

type CapabilityKey = keyof CapabilityTypes;

type CapabilityDefinition<T> = {
  /** 错误和诊断里的中文名。 */
  label: string;
  /** 可选校验；返回要落库的值（例如 zod 解析后的副本）。 */
  validate?: (item: T) => T;
  /** 返回全局唯一键；有值时注册前扫描所有插件。 */
  unique?: (item: T) => string;
  /** 诊断快照里的名称；默认用 labelOf。 */
  nameOf?: (item: T) => string;
};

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

function parseVersion(version: string): [number, number, number] | undefined {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(version);
  if (!match) return undefined;
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

function compareVersion(a: [number, number, number], b: [number, number, number]): number {
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) return a[i] - b[i];
  }
  return 0;
}

/** 最小 semver 范围：精确版本、^、~、*；不引入额外依赖。 */
function satisfies(version: string, range: string): boolean {
  if (range === '*' || range === '') return true;
  const actual = parseVersion(version);
  if (!actual) return false;
  const trimmed = range.trim();
  const operator = trimmed.startsWith('^') ? '^' : trimmed.startsWith('~') ? '~' : '=';
  const wanted = parseVersion(operator === '=' ? trimmed : trimmed.slice(1));
  if (!wanted) return false;
  const cmp = compareVersion(actual, wanted);
  if (operator === '=') return cmp === 0;
  if (cmp < 0) return false;
  if (operator === '~') return actual[0] === wanted[0] && actual[1] === wanted[1];
  // ^：主版本一致；0.x 时要求次版本一致。
  if (wanted[0] > 0) return actual[0] === wanted[0];
  return actual[0] === 0 && actual[1] === wanted[1];
}

function validateManifest(manifest: PluginManifest): Error | undefined {
  const parsed = PluginManifestSchema.safeParse(manifest);
  if (!parsed.success) {
    return new Error(parsed.error.issues[0]?.message ?? '插件 manifest 不合法');
  }
  if (manifest.apiVersion !== PLUGIN_API_VERSION) {
    return new Error(`插件 API 版本不兼容：需要 ${PLUGIN_API_VERSION}`);
  }
  for (const range of Object.values(manifest.dependencies ?? {})) {
    // 当前只支持 *、精确版本、^ 和 ~；其他语法在加载时明确拒绝。
    if (!RANGE_PATTERN.test(range)) {
      return new Error(`不支持的依赖版本范围：${range}`);
    }
  }
  return undefined;
}

function validateViewDefinition(view: KernelViewDefinition): Error | undefined {
  if (typeof view.kind !== 'string' || !view.kind) return new Error('视图 kind 不合法');
  if (!Number.isInteger(view.version) || view.version <= 0) {
    return new Error('视图 version 必须为正整数');
  }
  if (view.surface !== 'card' && view.surface !== 'activity') {
    return new Error('视图 surface 不合法');
  }
  if (typeof (view.propsSchema as { safeParse?: unknown } | undefined)?.safeParse !== 'function') {
    return new Error('视图 propsSchema 必须是 zod schema');
  }
  return undefined;
}

function labelOf(item: unknown, index: number): string {
  if (typeof item === 'string') return item;
  if (item && typeof item === 'object') {
    const record = item as Record<string, unknown>;
    for (const key of ['id', 'name', 'kind']) {
      if (typeof record[key] === 'string') return record[key];
    }
  }
  return String(index);
}

function emptyRegistrations(): Record<CapabilityKey, unknown[]> {
  return { tool: [], model: [], view: [], policy: [], 'skill-source': [], storage: [] };
}

function zodCapability<T>(schema: z.ZodType<T>, label: string): (item: T) => T {
  return (item) => {
    const parsed = schema.safeParse(item);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      const path = issue?.path.join('.');
      throw new Error(`${label}不合法：${path ? `${path} ` : ''}${issue?.message ?? '形状错误'}`);
    }
    return parsed.data;
  };
}

/** 能力注册规则：差异只在 validate / unique / nameOf，注册路径只有一条。 */
const CAPABILITIES = {
  tool: {
    label: '工具',
    unique: (item: ToolRegistration) => item.name,
    nameOf: (item: ToolRegistration) => item.name,
  },
  model: { label: '模型适配器' },
  view: {
    label: '视图',
    validate: (item: KernelViewDefinition) => {
      const invalid = validateViewDefinition(item);
      if (invalid) throw invalid;
      return item;
    },
    unique: (item: KernelViewDefinition) => viewKey(item.kind, item.version),
  },
  policy: {
    label: '策略',
    validate: zodCapability(ApprovalPolicySchema, '策略'),
  },
  'skill-source': {
    label: '技能来源',
    validate: zodCapability(SkillSourceSchema, '技能来源'),
  },
  storage: { label: '存储提供者' },
} satisfies { [K in CapabilityKey]: CapabilityDefinition<CapabilityTypes[K]> };

/**
 * 批次内按 manifest.dependencies 做稳定拓扑排序。
 * 依赖不在批次内或成环时保持原相对顺序，由 load() 报缺失依赖。
 */
function orderByDependencies<T extends { manifest: PluginManifest }>(items: T[]): T[] {
  const byID = new Map<string, T>();
  for (const item of items) {
    if (!byID.has(item.manifest.id)) byID.set(item.manifest.id, item);
  }
  const ordered: T[] = [];
  const seen = new Set<T>();
  const visit = (item: T): void => {
    if (seen.has(item)) return;
    seen.add(item);
    for (const id of Object.keys(item.manifest.dependencies ?? {})) {
      const dependency = byID.get(id);
      if (dependency && dependency !== item) visit(dependency);
    }
    ordered.push(item);
  };
  for (const item of items) visit(item);
  return ordered;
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
    const context: PluginContext = {
      tools: allow('tool')
        ? capabilityRegistry<ToolRegistration>(entry, 'tool')
        : denied(manifest.id, 'tool'),
      models: allow('model')
        ? capabilityRegistry<ModelAdapter>(entry, 'model')
        : denied(manifest.id, 'model'),
      views: allow('view')
        ? capabilityRegistry<KernelViewDefinition>(entry, 'view')
        : denied(manifest.id, 'view'),
      policy: allow('policy')
        ? capabilityRegistry<ApprovalPolicy>(entry, 'policy')
        : denied(manifest.id, 'policy'),
      skills: allow('skill-source')
        ? capabilityRegistry<SkillSource>(entry, 'skill-source')
        : denied(manifest.id, 'skill-source'),
      storage: allow('storage')
        ? capabilityRegistry<StorageProvider>(entry, 'storage')
        : denied(manifest.id, 'storage'),
      events: {
        on(name, handler) {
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
    };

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
          registrations: {
            tools: names<ToolRegistration>(entry, 'tool'),
            models: names<ModelAdapter>(entry, 'model'),
            views: names<KernelViewDefinition>(entry, 'view'),
            policies: names<ApprovalPolicy>(entry, 'policy'),
            skills: names<SkillSource>(entry, 'skill-source'),
            storages: names<StorageProvider>(entry, 'storage'),
          },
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

function isPathSpecifier(specifier: string): boolean {
  return (
    specifier.startsWith('.') || specifier.startsWith('/') || /^[A-Za-z]:[\\/]/.test(specifier)
  );
}

async function importPluginModule(specifier: string, baseDir: string): Promise<unknown> {
  if (isPathSpecifier(specifier)) {
    const absolute = isAbsolute(specifier) ? specifier : resolve(baseDir, specifier);
    return import(pathToFileURL(absolute).href);
  }
  return import(specifier);
}

/** 解析 manifest.renderer；相对路径按插件模块所在目录，实例来源按 baseDir。 */
function rendererPathOf(
  renderer: unknown,
  moduleSpecifier: string | undefined,
  baseDir: string
): string | undefined {
  if (typeof renderer !== 'string' || !renderer) return undefined;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(renderer)) return renderer;
  if (isAbsolute(renderer)) return renderer;
  const base =
    moduleSpecifier && isPathSpecifier(moduleSpecifier)
      ? dirname(resolve(baseDir, moduleSpecifier))
      : baseDir;
  return resolve(base, renderer);
}

/** 模块默认导出（或自身）必须是带 manifest/setup 的插件。 */
function resolvePluginExport(imported: unknown): LanePlugin {
  const candidate = pluginExportOf(imported);
  if (!isPluginLifecycle(candidate) || !isRecord((candidate as { manifest?: unknown }).manifest)) {
    throw new Error('模块默认导出不是 LanePlugin');
  }
  return candidate as unknown as LanePlugin;
}

/** 按 base → profile → source → runtime 合并单个插件的配置。 */
function pluginConfigFor(id: string, sourceConfig: unknown, options: LoadPluginsOptions): unknown {
  let out: unknown;
  for (const layer of [
    options.config?.[id],
    options.profileConfig?.[id],
    sourceConfig,
    options.runtime?.[id],
  ]) {
    if (layer === undefined) continue;
    out = isRecord(out) && isRecord(layer) ? { ...out, ...layer } : layer;
  }
  return out;
}

type SourceNode = {
  source: PluginSource;
  plugin: LanePlugin;
  module: string;
  index: number;
  manifest: PluginManifest;
};

/**
 * 加载实例/模块来源；按 manifest.dependencies 做稳定拓扑排序后加载。
 * 单个来源失败只记录，不影响后续来源；结果顺序仍按输入顺序。
 */
export async function loadPlugins(
  host: PluginHost,
  sources: PluginSource[],
  options: LoadPluginsOptions = {}
): Promise<PluginSourceResult[]> {
  const baseDir = options.baseDir ?? process.cwd();
  if (options.profile) host.setProfile(options.profile);

  const nodes: SourceNode[] = [];
  const results: Array<PluginSourceResult | undefined> = new Array(sources.length);

  for (const [index, source] of sources.entries()) {
    if (source.type === 'instance') {
      nodes.push({
        source,
        plugin: source.plugin,
        module: '<instance>',
        index,
        manifest: source.plugin.manifest,
      });
      continue;
    }
    try {
      const plugin = resolvePluginExport(await importPluginModule(source.module, baseDir));
      nodes.push({ source, plugin, module: source.module, index, manifest: plugin.manifest });
    } catch (error) {
      results[index] = {
        ...(source.id ? { id: source.id } : {}),
        module: source.module,
        status: 'failed',
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  for (const node of orderByDependencies(nodes)) {
    const id = node.plugin.manifest.id;
    const config = node.source.type === 'instance' ? node.source.config : undefined;
    const loaded = host.load(node.plugin, pluginConfigFor(id, config, options));
    const renderer = rendererPathOf(
      node.plugin.manifest.renderer,
      node.source.type === 'module' ? node.source.module : undefined,
      baseDir
    );
    results[node.index] = {
      id,
      module: node.module,
      ...(renderer ? { renderer } : {}),
      status: loaded.ok ? 'loaded' : 'failed',
      ...(loaded.ok ? {} : { error: loaded.error.message }),
    };
  }

  return results.filter((item): item is PluginSourceResult => item !== undefined);
}
