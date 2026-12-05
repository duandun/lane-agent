import { randomUUID } from 'node:crypto';
import {
  appendFile,
  copyFile,
  mkdir,
  readdir,
  readFile,
  rename,
  rm,
  writeFile,
} from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { Readable } from 'node:stream';
import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import {
  experimental_createSteering,
  createUIMessageStreamResponse,
  safeValidateUIMessages,
} from 'ai';
import {
  createPluginHost,
  loadPlugins,
  type LanePlugin,
  type PluginProfile,
  type PluginSource,
  type PluginSourceResult,
} from '@lane/lane-plugin';
import type {
  FileEntry,
  LaneErrorBody,
  LaneFormAnswer,
  LaneMessage,
  SessionInfo,
} from '@lane/lane-protocol';
import {
  AgentWriteSchema,
  FileBytesSchema,
  FileUploadChunkSchema,
  FileUploadStartSchema,
  LaneFormAnswerSchema,
  ModelPatchSchema,
  ModelWriteSchema,
  SaveSkillRequestSchema,
  SteerRequestSchema,
} from '@lane/lane-protocol';
import {
  generateTextFor,
  startChat,
  streamGenerateFor,
  type SteeringHolder,
  type Summarizer,
} from './agent';
import { listAgents } from './agents';
import { requireToken } from './auth';
import { resolveBuiltinProfile, type BuiltinProfileID } from './profiles';
import { loadLaneConfig } from './config';
import {
  ConfigApiError,
  deleteAgent,
  deleteModel,
  ensureIdentity,
  patchModel,
  readConfigLayers,
  seedAgents,
  writeAgent,
  writeModel,
} from './configApi';
import { DEFAULT_AGENTS } from './defaults';
import {
  InvalidCursorError,
  MessageNotFoundError,
  type SessionStore,
  type StoredSession,
} from '@lane/lane-plugin';
import { SQLITE_STORAGE_ID } from './storage/sqlite';
import type { AskForm } from './forms';
import { LocationError, resolveLocation } from './locations';
import { catalog, type KernelModelAdapter, type ModelResolver } from './models';
import type { ApprovalPolicy } from './policy';
import { skillInfo, type SkillSource } from './skills';
import { resolveWithin, type KernelTool } from './tools';

export { issueToken } from './auth';

export type LaneServerOptions = {
  token: string;
  databasePath: string;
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
  /** 传给选中存储 provider 的 open 配置；SQLite 默认用 databasePath。 */
  storageConfig?: unknown;
  /** dev 模式：模型调用失败时把上游原始错误返回给渲染端。 */
  dev?: boolean;
};

/** 运行态只放内存里的 abort/running，会话与消息本体都在 SQLite。 */
type Running = {
  running: boolean;
  abort?: AbortController;
  /** 当前 generation 的追问入口；overflow 重试时由 startChat 换成新对象。 */
  steering?: SteeringHolder;
};

/** 会话行 → 协议里的 SessionInfo。 */
function toInfo(s: StoredSession): SessionInfo {
  return {
    id: s.id,
    title: s.title,
    createdAt: s.createdAt,
    updatedAt: s.updatedAt,
    location: s.location,
  };
}

/**
 * 创建挂好路由与中间件的 express app；不 listen，由调用方 app.listen(port)。
 * 会话与消息持久化到 databasePath 指向的 SQLite 库，重启后仍在。
 */
export async function createLaneServer(opts: LaneServerOptions): Promise<Express> {
  const app = express();
  const plugins = createPluginHost();
  const profileID =
    typeof opts.profile === 'string' ? opts.profile : (opts.profile?.id ?? 'desktop-local');
  const profile =
    typeof opts.profile === 'object' ? opts.profile : resolveBuiltinProfile(profileID);
  if (!profile) throw new Error(`未知插件 profile：${profileID}`);
  // 全局 → 项目两层插件配置已在 loadLaneConfig 合并；profile 和 runtime patch 由宿主叠加。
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
  /** 分片上传任务：uploadId → 目标路径与临时文件。 */
  const uploads = new Map<
    string,
    { target: string; temp: string; size: number; nextIndex: number }
  >();
  const UPLOAD_MAX_BYTES = 100 * 1024 * 1024;
  /** 挂起的表单：toolCallId → 等待中的 Promise。 */
  const forms = new Map<string, { sessionID: string; resolve: (answer: LaneFormAnswer) => void }>();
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

  const fail = (
    res: Response,
    status: number,
    code: LaneErrorBody['code'],
    message: string,
    retryable = false
  ): void => {
    res.status(status).json({ code, message, retryable } satisfies LaneErrorBody);
  };

  /** 解析请求里的 location；缺省用 defaultLocation。 */
  const locationOf = (value: unknown): Promise<string> =>
    resolveLocation(typeof value === 'string' && value ? value : opts.defaultLocation);

  /** 把 location/cursor 错误统一映射成 400，其它异常交给错误中间件。 */
  const route =
    (
      fn: (req: Request, res: Response) => Promise<void> | void
    ): ((req: Request, res: Response) => Promise<void>) =>
    async (req, res) => {
      try {
        await fn(req, res);
      } catch (err) {
        if (err instanceof LocationError) return fail(res, 400, 'workspace', err.message);
        if (err instanceof InvalidCursorError) {
          return fail(res, 400, 'invalid-request', '非法的游标');
        }
        throw err;
      }
    };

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
    const s = await store.getSession(id);
    return s ? toInfo(s) : undefined;
  };

  const configOf = (location: string) =>
    loadLaneConfig({ globalPath: opts.configPath, location }).config;

  /** 当前激活的技能来源；后加载的插件可覆盖。 */
  const skillSourceOf = (): SkillSource | undefined => (plugins.skills() as SkillSource[])[0];

  /** 用权限策略构建本轮的工具审批判定；无策略时要求所有 requiresPermission 工具审批。 */
  const approvalOf = (permissionMode: 'read-only' | 'workspace' | 'full') => {
    const policies = plugins.policies() as ApprovalPolicy[];
    const policy = policies.find((item) => item.id === 'permission-mode') ?? policies[0];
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

  const cors = new Set(opts.cors ?? ['http://localhost:5173']);
  app.use((req, res, next) => {
    const origin = req.headers.origin;
    if (origin && cors.has(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Headers', 'authorization, content-type');
      res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS');
      res.setHeader('Access-Control-Max-Age', '86400');
    }
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  });

  app.use('/v1', requireToken(opts.token), express.json({ type: () => true, limit: '40mb' }));

  app.get('/v1/health', (_req, res) => {
    res.json({
      version: '0.1.0',
      capabilities: ['sessions', 'chat', 'models', 'agents', 'skills', 'files', 'forms', 'plugins'],
    });
  });

  app.get('/v1/plugins', (req, res) => {
    const requested = typeof req.query.profile === 'string' ? req.query.profile : undefined;
    if (!requested) {
      return res.json({
        ...plugins.snapshot(),
        sources: sourceDiagnostics,
        storage: storageID,
      });
    }
    // 诊断指定 profile 时在临时宿主里加载一遍，拿到实际状态和注册项后丢弃。
    const profile = resolveBuiltinProfile(requested);
    if (!profile) return fail(res, 404, 'not-found', '未知插件 profile');
    const inspect = createPluginHost();
    inspect.loadProfile(profile, { config: pluginBaseConfig, runtime: opts.pluginConfig });
    const snapshot = inspect.snapshot();
    res.json({
      ...snapshot,
      storage: storageID,
      sources: profile.plugins.map((plugin) => ({
        id: plugin.manifest.id,
        module: '<profile>',
        status: snapshot.plugins.find((item) => item.id === plugin.manifest.id)?.status ?? 'failed',
      })),
    });
  });

  // 插件 renderer 资源：只服务启动配置里声明过的本地文件，带鉴权和 CORS。
  app.get('/v1/plugins/:id/renderer', (req, res) => {
    const file = rendererPaths.get(String(req.params.id));
    if (!file) return fail(res, 404, 'not-found', '插件没有 renderer 入口');
    res.type('text/javascript');
    res.setHeader('Cache-Control', 'no-cache');
    res.sendFile(file, (error) => {
      if (!error || res.headersSent) return;
      fail(res, 404, 'not-found', 'renderer 不存在');
    });
  });

  app.get('/v1/info', (_req, res) => {
    // 双击启动时 cwd 可能是文件系统根目录，填进项目目录没有意义（与旧 app:info 一致）。
    const cwd = opts.defaultLocation;
    res.json({
      cwd: dirname(cwd) === cwd ? '' : cwd,
      platform: process.platform,
      arch: process.arch,
    });
  });

  app.get(
    '/v1/models',
    route(async (req, res) => {
      const location = await locationOf(req.query.location);
      const adapters = plugins.models() as KernelModelAdapter[];
      const data = catalog(configOf(location))
        .filter((entry) => adapters.some((adapter) => adapter.supports(entry)))
        .map((entry) => entry.info);
      res.json({ data });
    })
  );

  app.get(
    '/v1/agents',
    route(async (req, res) => {
      const location = await locationOf(req.query.location);
      res.json({ data: listAgents(configOf(location)) });
    })
  );

  app.get('/v1/agents/templates', (_req, res) => {
    res.json({ data: DEFAULT_AGENTS });
  });

  /** 配置写操作的业务错误按状态码回给客户端；其它异常交给全局错误中间件。 */
  const configResult = (res: Response, run: () => void): void => {
    try {
      run();
      res.json({ ok: true });
    } catch (err) {
      if (err instanceof ConfigApiError) return fail(res, err.status, err.code, err.message);
      throw err;
    }
  };

  app.get(
    '/v1/config',
    route(async (req, res) => {
      const location = await locationOf(req.query.location);
      let layers: ReturnType<typeof readConfigLayers>;
      try {
        layers = readConfigLayers(opts.configPath, location);
      } catch (err) {
        if (err instanceof ConfigApiError) return fail(res, err.status, err.code, err.message);
        throw err;
      }
      const layer = req.query.layer;
      const config =
        layer === 'global' ? layers.global : layer === 'project' ? layers.project : layers.merged;
      res.json({ config });
    })
  );

  app.put(
    '/v1/config/models/:providerID/:modelID',
    route(async (req, res) => {
      const parsed = ModelWriteSchema.safeParse(req.body);
      if (!parsed.success) return fail(res, 400, 'invalid-request', '模型配置不合法');
      configResult(res, () =>
        writeModel(
          opts.configPath,
          String(req.params.providerID),
          String(req.params.modelID),
          parsed.data
        )
      );
    })
  );

  app.patch(
    '/v1/config/models/:providerID/:modelID',
    route(async (req, res) => {
      const parsed = ModelPatchSchema.safeParse(req.body);
      if (!parsed.success) return fail(res, 400, 'invalid-request', '模型配置不合法');
      configResult(res, () =>
        patchModel(
          opts.configPath,
          String(req.params.providerID),
          String(req.params.modelID),
          parsed.data
        )
      );
    })
  );

  app.delete(
    '/v1/config/models/:providerID/:modelID',
    route(async (req, res) => {
      configResult(res, () =>
        deleteModel(opts.configPath, String(req.params.providerID), String(req.params.modelID))
      );
    })
  );

  app.put(
    '/v1/config/agents/:id',
    route(async (req, res) => {
      const parsed = AgentWriteSchema.safeParse(req.body);
      if (!parsed.success) return fail(res, 400, 'invalid-request', '角色配置不合法');
      const location = await locationOf(req.query.location);
      configResult(res, () => writeAgent(location, String(req.params.id), parsed.data));
    })
  );

  app.delete(
    '/v1/config/agents/:id',
    route(async (req, res) => {
      const location = await locationOf(req.query.location);
      configResult(res, () => deleteAgent(location, String(req.params.id)));
    })
  );

  app.post(
    '/v1/config/agents/seed',
    route(async (req, res) => {
      const location = await locationOf(req.query.location);
      res.json({ seeded: seedAgents(location) });
    })
  );

  app.post('/v1/config/identity', (_req, res) => {
    try {
      res.json({ path: ensureIdentity(opts.configPath) });
    } catch (err) {
      if (err instanceof ConfigApiError) return fail(res, err.status, err.code, err.message);
      throw err;
    }
  });

  app.get(
    '/v1/skills',
    route(async (req, res) => {
      await locationOf(req.query.location);
      const source = skillSourceOf();
      const entries = source ? await source.list(skillsRoot) : [];
      res.json({
        data: entries.map((entry) => entry.info),
        ...skillInfo(skillsRoot),
      });
    })
  );

  app.post(
    '/v1/skills',
    route(async (req, res) => {
      const parsed = SaveSkillRequestSchema.safeParse(req.body);
      if (!parsed.success) return fail(res, 400, 'invalid-request', '技能参数不合法');
      const source = skillSourceOf();
      if (!source?.save) return fail(res, 500, 'internal', '技能来源不可用');
      res.json(await source.save(skillsRoot, parsed.data));
    })
  );

  app.get(
    '/v1/locations/resolve',
    route(async (req, res) => {
      const path = typeof req.query.path === 'string' ? req.query.path : '';
      const location = await resolveLocation(path);
      res.json({ location });
    })
  );

  app.get(
    '/v1/files',
    route(async (req, res) => {
      const location = await locationOf(req.query.location);
      const path = typeof req.query.path === 'string' ? req.query.path : '';
      if (!path) return fail(res, 400, 'invalid-request', '缺少 path');
      let target: string;
      try {
        target = await resolveWithin(location, path);
      } catch {
        return fail(res, 400, 'invalid-request', '路径越界');
      }
      let content: string;
      try {
        content = await readFile(target, 'utf8');
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
          return fail(res, 404, 'not-found', '文件不存在');
        }
        throw error;
      }
      if (Buffer.byteLength(content, 'utf8') > 1024 * 1024) {
        return fail(res, 400, 'invalid-request', '文件超过 1MB');
      }
      res.json({ content });
    })
  );

  app.get(
    '/v1/files/list',
    route(async (req, res) => {
      const location = await locationOf(req.query.location);
      const dir = typeof req.query.dir === 'string' && req.query.dir ? req.query.dir : '.';
      let target: string;
      try {
        target = await resolveWithin(location, dir);
      } catch {
        return fail(res, 400, 'invalid-request', '路径越界');
      }
      let dirents;
      try {
        dirents = await readdir(target, { withFileTypes: true });
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code === 'ENOENT') return fail(res, 404, 'not-found', '目录不存在');
        if (code === 'ENOTDIR') return fail(res, 400, 'invalid-request', '路径不是目录');
        throw error;
      }
      const entries: FileEntry[] = dirents
        .map((entry) => ({
          name: entry.name,
          path: relative(location, join(target, entry.name)).split(sep).join('/'),
          dir: entry.isDirectory(),
        }))
        .sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name));
      res.json({ entries });
    })
  );

  app.post(
    '/v1/files/bytes',
    route(async (req, res) => {
      const location = await locationOf(req.query.location);
      const path = typeof req.query.path === 'string' ? req.query.path : '';
      const parsed = FileBytesSchema.safeParse(req.body);
      if (!path || !parsed.success) {
        return fail(res, 400, 'invalid-request', '缺少 path 或 data');
      }
      const body = Buffer.from(parsed.data.data, 'base64');
      if (body.byteLength > 100 * 1024 * 1024) {
        return fail(res, 400, 'invalid-request', '文件超过 100MB');
      }
      let target: string;
      try {
        target = await resolveWithin(location, path);
      } catch {
        return fail(res, 400, 'invalid-request', '路径越界');
      }
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, body);
      res.json({ ok: true });
    })
  );

  // 分片上传：临时文件放系统临时目录，complete 后再原子落到工作区。
  app.post(
    '/v1/files/uploads',
    route(async (req, res) => {
      const location = await locationOf(req.query.location);
      const parsed = FileUploadStartSchema.safeParse(req.body);
      if (!parsed.success) return fail(res, 400, 'invalid-request', '缺少 path');
      let target: string;
      try {
        target = await resolveWithin(location, parsed.data.path);
      } catch {
        return fail(res, 400, 'invalid-request', '路径越界');
      }
      const id = randomUUID();
      const temp = join(tmpdir(), 'lane-uploads', `${id}.part`);
      await mkdir(dirname(temp), { recursive: true });
      await writeFile(temp, Buffer.alloc(0));
      uploads.set(id, { target, temp, size: 0, nextIndex: 0 });
      res.json({ uploadId: id });
    })
  );

  app.post(
    '/v1/files/uploads/:id/chunks',
    route(async (req, res) => {
      const id = String(req.params.id);
      const upload = uploads.get(id);
      if (!upload) return fail(res, 404, 'not-found', '上传任务不存在');
      const parsed = FileUploadChunkSchema.safeParse(req.body);
      if (!parsed.success) return fail(res, 400, 'invalid-request', 'chunk 格式不合法');
      if (parsed.data.index !== upload.nextIndex) {
        return fail(res, 400, 'invalid-request', '分片顺序不合法');
      }
      const chunk = Buffer.from(parsed.data.data, 'base64');
      if (upload.size + chunk.byteLength > UPLOAD_MAX_BYTES) {
        uploads.delete(id);
        await rm(upload.temp, { force: true });
        return fail(res, 400, 'invalid-request', '文件超过 100MB');
      }
      await appendFile(upload.temp, chunk);
      upload.size += chunk.byteLength;
      upload.nextIndex += 1;
      res.json({ ok: true });
    })
  );

  app.post(
    '/v1/files/uploads/:id/complete',
    route(async (req, res) => {
      const id = String(req.params.id);
      const upload = uploads.get(id);
      if (!upload) return fail(res, 404, 'not-found', '上传任务不存在');
      // 先摘掉任务，避免并发的第二次 complete 和清理过程抢同一个临时文件。
      uploads.delete(id);
      await mkdir(dirname(upload.target), { recursive: true });
      const partial = `${upload.target}.${randomUUID()}.part`;
      try {
        await copyFile(upload.temp, partial);
        await rename(partial, upload.target);
        res.json({ path: upload.target, size: upload.size });
      } finally {
        await rm(upload.temp, { force: true });
        await rm(partial, { force: true });
      }
    })
  );

  app.delete(
    '/v1/files/uploads/:id',
    route(async (req, res) => {
      const id = String(req.params.id);
      const upload = uploads.get(id);
      if (upload) {
        uploads.delete(id);
        await rm(upload.temp, { force: true });
      }
      res.json({ ok: true });
    })
  );

  app.post(
    '/v1/files',
    route(async (req, res) => {
      const location = await locationOf(req.query.location);
      const path = typeof req.query.path === 'string' ? req.query.path : '';
      const content = req.body?.content;
      if (!path || typeof content !== 'string') {
        return fail(res, 400, 'invalid-request', '缺少 path 或 content');
      }
      if (Buffer.byteLength(content, 'utf8') > 1024 * 1024) {
        return fail(res, 400, 'invalid-request', '文件超过 1MB');
      }
      let target: string;
      try {
        target = await resolveWithin(location, path);
      } catch {
        return fail(res, 400, 'invalid-request', '路径越界');
      }
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, content, 'utf8');
      res.json({ ok: true });
    })
  );

  app.post(
    '/v1/generate',
    route(async (req, res) => {
      const location = await locationOf(req.query.location);
      const config = configOf(location);
      const prompt = req.body?.prompt;
      if (typeof prompt !== 'string' || !prompt) {
        return fail(res, 400, 'invalid-request', '缺少 prompt');
      }
      if (Buffer.byteLength(prompt, 'utf8') > 64 * 1024) {
        return fail(res, 400, 'invalid-request', 'prompt 超过 64KB');
      }
      const agentID =
        typeof req.body?.agent === 'string' && req.body.agent ? req.body.agent : undefined;
      const skill = typeof req.body?.skill === 'string' ? req.body.skill : undefined;

      // 流式生成给 useCompletion 用；非流式保持原 JSON 返回。
      if (req.body?.stream === true) {
        const abort = new AbortController();
        res.on('close', () => {
          if (!res.writableEnded) abort.abort();
        });
        const streamed = await streamGenerateFor({
          dev: opts.dev,
          config,
          modelRef: req.body?.model,
          agentID,
          prompt,
          system: req.body?.system,
          skill,
          resolveModel,
          abortSignal: abort.signal,
        });
        if (!streamed.ok) {
          const { status, code, message, retryable } = streamed.failure;
          return fail(res, status, code, message, retryable);
        }
        const response = createUIMessageStreamResponse({ stream: streamed.stream });
        for (const [k, v] of response.headers) res.setHeader(k, v);
        res.status(response.status);
        if (response.body) Readable.fromWeb(response.body as any).pipe(res);
        else res.end();
        return;
      }

      const result = await generateTextFor({
        config,
        modelRef: req.body?.model,
        agentID,
        prompt,
        system: req.body?.system,
        skill,
        resolveModel,
      });
      if (!result.ok) {
        const { status, code, message, retryable } = result.failure;
        return fail(res, status, code, message, retryable);
      }
      res.json({ text: result.text });
    })
  );

  app.get(
    '/v1/sessions',
    route(async (req, res) => {
      const limit = Number(req.query.limit);
      const cursor = typeof req.query.cursor === 'string' ? req.query.cursor : undefined;
      const archived = req.query.archived === '1' || req.query.archived === 'true';
      const location =
        typeof req.query.location === 'string' && req.query.location
          ? await resolveLocation(req.query.location)
          : undefined;
      const page = await store.listSessions({ limit, cursor, archived, location });
      res.json({ data: page.data.map(toInfo), next: page.next });
    })
  );

  app.post(
    '/v1/sessions',
    route(async (req, res) => {
      const location = await locationOf(req.body?.location);
      const title =
        typeof req.body?.title === 'string' && req.body.title ? req.body.title : '新会话';
      const info = toInfo(await store.createSession({ location, title }));
      res.status(201).json(info);
    })
  );

  app.get(
    '/v1/sessions/:id',
    route(async (req, res) => {
      const info = await sessionInfo(String(req.params.id));
      if (!info) return fail(res, 404, 'not-found', '会话不存在');
      res.json(info);
    })
  );

  app.get(
    '/v1/sessions/:id/messages',
    route(async (req, res) => {
      const id = String(req.params.id);
      if (!(await store.getSession(id))) return fail(res, 404, 'not-found', '会话不存在');
      const limit = Number(req.query.limit);
      const cursor = typeof req.query.cursor === 'string' ? req.query.cursor : undefined;
      const page = await store.listMessages(id, { limit, cursor });
      // 仓储按 seq 倒序翻页，响应页内翻回时间序；跨页整体仍是最新在前。
      res.json({ data: [...page.data].reverse(), next: page.next });
    })
  );

  // 重命名（设计里的 PATCH/POST 合并成 POST）
  app.post(
    '/v1/sessions/:id',
    route(async (req, res) => {
      const id = String(req.params.id);
      if (!(await store.getSession(id))) return fail(res, 404, 'not-found', '会话不存在');
      if (typeof req.body?.title !== 'string') {
        return fail(res, 400, 'invalid-request', 'title 必须是字符串');
      }
      const updated = await store.updateSessionTitle(id, req.body.title);
      res.json(toInfo(updated!));
    })
  );

  app.delete(
    '/v1/sessions/:id',
    route(async (req, res) => {
      const id = String(req.params.id);
      if (!(await store.getSession(id))) return fail(res, 404, 'not-found', '会话不存在');
      if (runningOf(id).running) return fail(res, 409, 'invalid-request', '会话正在运行', true);
      cancelSessionForms(id);
      await store.deleteSession(id);
      running.delete(id);
      res.json({ ok: true });
    })
  );

  // 唯一运行入口：body 里是完整 UIMessage 历史（含本轮 user 消息），
  // 审批、文本、工具结果都走 UI message stream，响应体供 useChat 消费。
  app.post(
    '/v1/chat',
    route(async (req, res) => {
      const body = req.body ?? {};
      const messages = body.messages;
      if (!Array.isArray(messages) || messages.length === 0) {
        return fail(res, 400, 'invalid-request', '缺少 messages');
      }
      if (messages.length > 500) {
        return fail(res, 400, 'invalid-request', '消息数量超过上限');
      }

      let sessionID: string;
      let session: StoredSession;
      if (typeof body.sessionID === 'string' && body.sessionID) {
        sessionID = body.sessionID;
        const existing = await store.getSession(sessionID);
        if (!existing) return fail(res, 404, 'not-found', '会话不存在');
        session = existing;
      } else {
        const location = await locationOf(body.location);
        session = await store.createSession({ location, title: '新会话' });
        sessionID = session.id;
      }
      const state = runningOf(sessionID);
      if (state.running) return fail(res, 409, 'invalid-request', '会话正在运行', true);

      // 先同步占住运行位：等待期间到达的 /steer 才有对象可注入，也避免并发请求同时通过检查。
      const abort = new AbortController();
      state.running = true;
      state.abort = abort;
      state.steering = { current: experimental_createSteering() };
      const finish = (): void => {
        state.running = false;
        state.abort = undefined;
        state.steering = undefined;
      };

      try {
        // 信任边界交给 AI SDK：非法消息直接 400，而不是 500。
        const validated = await safeValidateUIMessages<LaneMessage>({ messages });
        if (!validated.success) {
          finish();
          return fail(res, 400, 'invalid-request', 'messages 形状不合法');
        }

        const location = await resolveLocation(session.location);
        const loaded = loadLaneConfig({ globalPath: opts.configPath, location });
        const config = loaded.config;
        const agentID = typeof body.agent === 'string' && body.agent ? body.agent : undefined;
        const permissionMode =
          body.permissionMode === 'workspace' || body.permissionMode === 'full'
            ? body.permissionMode
            : body.permissionMode === 'read-only' || body.permissionMode === undefined
              ? 'read-only'
              : undefined;
        if (!permissionMode) {
          finish();
          return fail(res, 400, 'invalid-request', 'permissionMode 不合法');
        }
        const skillIDs = Array.isArray(body.skills)
          ? body.skills.filter((id: unknown): id is string => typeof id === 'string')
          : [];

        try {
          await store.mergeMessages(sessionID, validated.data, {
            ...(typeof body.truncateAfter === 'string' && body.truncateAfter
              ? { truncateAfter: body.truncateAfter }
              : {}),
          });
        } catch (error) {
          if (error instanceof MessageNotFoundError) {
            finish();
            return fail(res, 400, 'invalid-request', 'truncateAfter 指向的消息不存在');
          }
          throw error;
        }

        const history = await store.listAllMessages(sessionID);
        const current = await store.getSession(sessionID);
        if (current?.title === '新会话') {
          const first = history.find((message) => message.role === 'user');
          // 跳过用于模型的首行文件清单，标题取用户真正输入的文字。
          const text = first?.parts.find(
            (p) =>
              p.type === 'text' &&
              (p.providerMetadata as { lane?: { kind?: string } } | undefined)?.lane?.kind !==
                'files'
          ) as { text?: unknown } | undefined;
          if (typeof text?.text === 'string' && text.text) {
            await store.updateSessionTitle(sessionID, text.text.slice(0, 30));
          }
        }

        let started;
        try {
          started = await startChat({
            sessionID,
            config,
            location,
            messages: history as LaneMessage[],
            modelRef: body.model as { providerID: string; id: string } | undefined,
            agentID,
            skillIDs,
            instructionPaths: loaded.instructionPaths,
            configPaths: [opts.configPath, join(location, '.lane', 'lane.json')],
            skillsRoot,
            resolveModel,
            summarize: opts.summarize,
            askForm,
            toolResolver: (context) => plugins.resolveTools(context),
            viewDefinitions: plugins.views(),
            requiresApproval: approvalOf(permissionMode),
            resolveSkills: skillSourceOf()
              ? (ids, root) => skillSourceOf()!.resolve(ids, root)
              : undefined,
            abortSignal: abort.signal,
            steering: state.steering,
            dev: opts.dev,
            persistHistory: (messages) => store.replaceMessages(sessionID, messages),
          });
        } catch {
          finish();
          return fail(res, 500, 'internal', '运行失败');
        }
        if (!started.ok) {
          finish();
          const { status, code, message, retryable } = started.failure;
          return fail(res, status, code, message, retryable);
        }
        const run = started.run;

        // 折叠完成（含失败但未中断时带 metadata.error 的 assistant）后按 id 合并写回；
        // 中断/取消时 msgs 为 undefined，保留已落库的客户端历史。
        void run.messages
          .then(async (msgs) => {
            if (msgs && msgs.length > 0) {
              await store.mergeMessages(sessionID, msgs, { authoritativeMetadata: true });
            }
          })
          .catch((err: unknown) => {
            // 落库失败不阻塞本轮响应，只记脱敏日志；finally 负责清 running/abort。
            console.error('持久化本轮消息失败:', err instanceof Error ? err.message : String(err));
          })
          .finally(finish);

        const response = createUIMessageStreamResponse({ stream: run.stream });
        for (const [k, v] of response.headers) res.setHeader(k, v);
        res.status(response.status);
        if (response.body) Readable.fromWeb(response.body as any).pipe(res);
        else res.end();
        // 客户端中途断开（未正常收完）时中止本轮，避免会话卡在 running 状态。
        res.on('close', () => {
          if (!res.writableEnded) abort.abort();
        });
      } catch (error) {
        finish();
        throw error;
      }
    })
  );

  app.post(
    '/v1/sessions/:id/forms/:formID/reply',
    route(async (req, res) => {
      const sessionID = String(req.params.id);
      const formID = String(req.params.formID);
      if (!(await store.getSession(sessionID))) {
        return fail(res, 404, 'not-found', '会话不存在');
      }
      const pending = forms.get(formID);
      if (!pending || pending.sessionID !== sessionID) {
        if (settledForms.get(formID) === sessionID) {
          return fail(res, 409, 'invalid-request', '表单已处理');
        }
        return fail(res, 404, 'not-found', '表单不存在');
      }
      const parsed = LaneFormAnswerSchema.safeParse({ ...req.body, formID });
      if (!parsed.success) return fail(res, 400, 'invalid-request', '答案格式不合法');
      pending.resolve(parsed.data);
      res.json({ ok: true });
    })
  );

  app.post(
    '/v1/sessions/:id/interrupt',
    route(async (req, res) => {
      const id = String(req.params.id);
      if (!(await store.getSession(id))) return fail(res, 404, 'not-found', '会话不存在');
      runningOf(id).abort?.abort();
      res.json({ ok: true });
    })
  );

  // 运行中追问：注入当前 generation 的下一个 step；未运行时由客户端退回普通发送。
  app.post(
    '/v1/sessions/:id/steer',
    route(async (req, res) => {
      const id = String(req.params.id);
      if (!(await store.getSession(id))) return fail(res, 404, 'not-found', '会话不存在');
      const parsed = SteerRequestSchema.safeParse(req.body ?? {});
      if (!parsed.success) return fail(res, 400, 'invalid-request', 'steer 格式不合法');
      const state = runningOf(id);
      if (!state.running || !state.steering) {
        return fail(res, 409, 'invalid-request', '会话未在运行', true);
      }
      void state.steering.current
        .steer(parsed.data.text, parsed.data.id ? { id: parsed.data.id } : undefined)
        .then((outcome) => {
          if (outcome.type === 'not-delivered') {
            console.warn('追问未送达:', outcome.reason);
          }
        });
      res.status(202).json({ ok: true });
    })
  );

  app.use('/v1', (_req, res) => fail(res, 404, 'not-found', '接口不存在'));

  // 不向客户端泄露堆栈；JSON 解析失败单独归为 invalid-request。
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    const type = (err as { type?: string })?.type;
    if (type === 'entity.parse.failed') {
      fail(res, 400, 'invalid-request', '请求体不是合法 JSON');
      return;
    }
    if (type === 'entity.too.large') {
      fail(res, 400, 'invalid-request', '请求体过大');
      return;
    }
    fail(res, 500, 'internal', '服务器内部错误');
  });

  return app;
}
