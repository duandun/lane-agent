import type { z } from 'zod';
import type { LaneForm, LaneFormAnswer, ViewDescriptor, ViewSurface } from '@lane/lane-protocol';
import type { ApprovalPolicy, SkillSource } from './contracts';
import type { Disposer } from './lifecycle';
import type { StorageProvider } from './storage';
import type { Permission, PluginManifest } from './manifest';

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

/** 内核侧视图定义：只描述数据和放置，不包含渲染组件。 */
export type KernelViewDefinition = {
  kind: string;
  version: number;
  surface: ViewSurface;
  /** 校验持久化描述符的 props。 */
  propsSchema: z.ZodType;
};

/** 一种能力的注册表；register 返回撤销函数。 */
export type Registry<T> = {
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
