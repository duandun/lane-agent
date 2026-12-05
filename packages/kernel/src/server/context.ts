import { dirname, isAbsolute, join, resolve } from 'node:path';
import { homedir } from 'node:os';
import {
  createPluginHost,
  loadPlugins,
  type PluginHost,
  type PluginSource,
  type PluginSourceResult,
  type SessionStore,
  type SkillSource,
} from '@lane/lane-plugin';
import type { LaneFormAnswer, SessionInfo } from '@lane/lane-protocol';
import { loadLaneConfig, type LaneConfig } from '../config';
import type { AskForm } from '../tools/forms';
import { resolveLocation } from '../workspace/locations';
import type { KernelModelAdapter, ModelResolver } from '../agent/models';
import { resolveBuiltinProfile } from '../plugins/profiles';
import { SQLITE_STORAGE_ID } from '../storage/sqlite';
import type { KernelTool } from '../tools';
import { toInfo } from './helpers';
import type { LaneServerOptions, Running } from './types';

export type PendingUpload = {
  target: string;
  temp: string;
  size: number;
  nextIndex: number;
};

export type PendingForm = {
  sessionID: string;
  resolve: (answer: LaneFormAnswer) => void;
};

export type ServerContext = {
  opts: LaneServerOptions;
  store: SessionStore;
  plugins: PluginHost;
  storageID: string;
  /** lane.json 合并后的插件配置，诊断指定 profile 时复用。 */
  pluginBaseConfig?: Record<string, unknown>;
  sourceDiagnostics: Array<PluginSourceResult & { rendererUrl?: string }>;
  rendererPaths: Map<string, string>;
  skillsRoot: string;
  running: Map<string, Running>;
  uploads: Map<string, PendingUpload>;
  uploadMaxBytes: number;
  forms: Map<string, PendingForm>;
  settledForms: Map<string, string>;
  askForm: AskForm;
  cancelSessionForms(sessionID: string): void;
  locationOf(value: unknown): Promise<string>;
  configOf(location: string): LaneConfig;
  skillSourceOf(): SkillSource | undefined;
  approvalOf(permissionMode: 'read-only' | 'workspace' | 'full'): (tool: KernelTool) => boolean;
  resolveModel: ModelResolver;
  runningOf(id: string): Running;
  sessionInfo(id: string): Promise<SessionInfo | undefined>;
};

/** 读取插件 profile、加载插件与存储，并组装所有路由共享的运行态和工具函数。 */
export async function createServerContext(opts: LaneServerOptions): Promise<ServerContext> {
  const plugins = createPluginHost();
  const profileID =
    typeof opts.profile === 'string' ? opts.profile : (opts.profile?.id ?? 'desktop-local');
  const profile =
    typeof opts.profile === 'object' ? opts.profile : resolveBuiltinProfile(profileID);
  if (!profile) throw new Error(`未知插件 profile：${profileID}`);

  const loadedConfig = loadLaneConfig({
    globalPath: opts.configPath,
    location: opts.defaultLocation,
  }).config;
  const pluginConfig = loadedConfig.plugins;
  const pluginBaseConfig = pluginConfig?.config;
  const pluginEntries = pluginConfig?.entries ?? [];
  const sourceResults: PluginSourceResult[] = await loadPlugins(
    plugins,
    [
      ...profile.plugins.map((plugin): PluginSource => ({ type: 'instance', plugin })),
      ...pluginEntries.map((entry): PluginSource => ({
        type: 'module',
        module: entry.module,
        ...(entry.id ? { id: entry.id } : {}),
        ...(entry.renderer ? { renderer: entry.renderer } : {}),
      })),
      ...(opts.plugins ?? []).map((plugin): PluginSource => ({ type: 'instance', plugin })),
      ...(opts.pluginSources ?? []),
    ],
    {
      config: pluginBaseConfig,
      profileConfig: profile.config,
      runtime: opts.pluginConfig,
      baseDir: opts.defaultLocation,
      profile: profile.id,
    }
  );
  for (const result of sourceResults) {
    if (result.status === 'failed') {
      console.error(`插件 ${result.id ?? result.module} 加载失败：`, result.error);
    }
  }

  // 已加载插件的 renderer 入口；只服务声明过的本地文件。
  const rendererPaths = new Map<string, string>();
  for (const result of sourceResults) {
    if (result.status !== 'loaded' || !result.id || !result.renderer) continue;
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(result.renderer)) continue;
    rendererPaths.set(
      result.id,
      isAbsolute(result.renderer) ? result.renderer : resolve(opts.defaultLocation, result.renderer)
    );
  }
  const sourceDiagnostics = sourceResults.map((result) => ({
    ...result,
    ...(result.id && rendererPaths.has(result.id)
      ? { rendererUrl: `/v1/plugins/${encodeURIComponent(result.id)}/renderer` }
      : {}),
  }));

  // 启动时选择一个存储 provider；运行期不切换。
  const storageID = opts.storage ?? profile.storage ?? loadedConfig.storage ?? SQLITE_STORAGE_ID;
  const storageProvider = plugins.storageProviders().find((item) => item.id === storageID);
  if (!storageProvider) throw new Error(`未知存储提供者：${storageID}`);
  let store: SessionStore;
  try {
    const storageConfig =
      opts.storageConfig ??
      (storageID === SQLITE_STORAGE_ID ? { path: opts.databasePath } : undefined);
    store = await storageProvider.open({
      dataDir: dirname(opts.databasePath),
      ...(storageConfig !== undefined ? { config: storageConfig } : {}),
    });
  } catch (error) {
    throw new Error(
      `存储提供者 ${storageID} 初始化失败：${error instanceof Error ? error.message : String(error)}`
    );
  }

  const skillsRoot = opts.skillsRoot ?? join(homedir(), '.agents', 'skills');
  const running = new Map<string, Running>();
  const uploads = new Map<string, PendingUpload>();
  const uploadMaxBytes = 100 * 1024 * 1024;
  const forms = new Map<string, PendingForm>();
  const settledForms = new Map<string, string>();

  const cancelSessionForms = (sessionID: string): void => {
    for (const [id, form] of forms) {
      if (form.sessionID !== sessionID) continue;
      form.resolve({ formID: id, cancel: true });
    }
  };

  const askForm: AskForm = (form, { formID, signal }) =>
    new Promise((resolve) => {
      const settle = (answer: LaneFormAnswer): void => {
        forms.delete(formID);
        if (!answer.cancel) settledForms.set(formID, form.sessionID);
        signal?.removeEventListener('abort', onAbort);
        resolve(answer);
      };
      const onAbort = (): void => settle({ formID, cancel: true });
      forms.set(formID, { sessionID: form.sessionID, resolve: settle });
      signal?.addEventListener('abort', onAbort, { once: true });
    });

  /** 解析请求里的 location；缺省用 defaultLocation。 */
  const locationOf = (value: unknown): Promise<string> =>
    resolveLocation(typeof value === 'string' && value ? value : opts.defaultLocation);

  /** 取 id 对应的运行态（懒创建），chat/interrupt/delete 共用。 */
  const runningOf = (id: string): Running => {
    let state = running.get(id);
    if (!state) {
      state = { running: false };
      running.set(id, state);
    }
    return state;
  };

  const sessionInfo = async (id: string): Promise<SessionInfo | undefined> => {
    const session = await store.getSession(id);
    return session ? toInfo(session) : undefined;
  };

  const configOf = (location: string) =>
    loadLaneConfig({ globalPath: opts.configPath, location }).config;

  /** 当前激活的技能来源；后加载的插件可覆盖。 */
  const skillSourceOf = (): SkillSource | undefined => plugins.skills()[0];

  /** 用权限策略构建本轮的工具审批判定；后加载的插件可以覆盖 permission-mode。 */
  const approvalOf = (permissionMode: 'read-only' | 'workspace' | 'full') => {
    const policies = plugins.policies();
    const policy =
      [...policies].reverse().find((item) => item.id === 'permission-mode') ?? policies[0];
    return (tool: KernelTool) =>
      policy ? policy.requiresApproval(tool, { permissionMode }) : tool.requiresPermission;
  };

  /** 反向遍历适配器，后加载的插件可覆盖内置实现。 */
  const resolveModel: ModelResolver = (entry, options) => {
    const adapters = plugins.models() as KernelModelAdapter[];
    for (let i = adapters.length - 1; i >= 0; i--) {
      const model = adapters[i].create(entry, options);
      if (model) return model;
    }
    return undefined;
  };

  return {
    opts,
    store,
    plugins,
    storageID,
    pluginBaseConfig,
    sourceDiagnostics,
    rendererPaths,
    skillsRoot,
    running,
    uploads,
    uploadMaxBytes,
    forms,
    settledForms,
    askForm,
    cancelSessionForms,
    locationOf,
    configOf,
    skillSourceOf,
    approvalOf,
    resolveModel,
    runningOf,
    sessionInfo,
  };
}
