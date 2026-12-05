import type { LanePlugin, PluginProfile, PluginSource } from '@lane/lane-plugin';
import type { SteeringHolder, Summarizer } from '../agent';
import type { BuiltinProfileID } from '../plugins/profiles';

export type LaneServerOptions = {
  token: string;
  /** 内核数据目录；存储 provider 决定自己的数据库/文件位置。 */
  dataDir: string;
  configPath: string;
  defaultLocation: string;
  cors?: string[];
  summarize?: Summarizer;
  /** 只给测试注入；默认 ~/.agents/skills。 */
  skillsRoot?: string;
  /** 额外加载的插件；profile 先加载，这些插件在之后追加。 */
  plugins?: LanePlugin[];
  /** 运行时插件来源（实例或可信本地模块），在 opts.plugins 之后加载。 */
  pluginSources?: PluginSource[];
  /** 插件 profile；默认 desktop-local（与现有桌面/浏览器行为等价）。 */
  profile?: BuiltinProfileID | PluginProfile;
  /** 运行时插件配置 patch，优先级高于 lane.json 和 profile 配置。 */
  pluginConfig?: Record<string, unknown>;
  /** 存储提供者 id；优先级高于 profile 和 lane.json，未配置时用 SQLite。 */
  storage?: string;
  /** 传给选中存储 provider 的 open 配置。 */
  storageConfig?: unknown;
  /** dev 模式：模型调用失败时把上游原始错误返回给渲染端。 */
  dev?: boolean;
};

/** 运行态只放内存里的 abort/running，会话与消息本体都在存储 provider。 */
export type Running = {
  running: boolean;
  abort?: AbortController;
  /** 当前 generation 的追问入口；overflow 重试时由 startChat 换成新对象。 */
  steering?: SteeringHolder;
};
