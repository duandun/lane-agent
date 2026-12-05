import { dirname, isAbsolute, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { isPluginLifecycle, pluginExportOf } from './lifecycle';
import { isRecord, orderByDependencies } from './config';
import type { PluginManifest } from './manifest';
import type { PluginHost } from './host';
import type { PluginStatus } from './entry';
import type { LanePlugin, PluginProfile, ProfileLoadOptions, ProfileLoadResult } from './types';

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

/** 把 profile 展开成实例来源；profile 只负责组合，不负责加载。 */
export function expandProfile(profile: PluginProfile): PluginSource[] {
  return profile.plugins.map((plugin) => ({ type: 'instance', plugin }));
}

/** profile 加载就是“展开 + loadPlugins”，结果按 profile 顺序映射。 */
export async function loadProfilePlugins(
  host: PluginHost,
  profile: PluginProfile,
  options: ProfileLoadOptions = {}
): Promise<ProfileLoadResult> {
  const results = await loadPlugins(host, expandProfile(profile), {
    config: options.config,
    profileConfig: profile.config,
    runtime: options.runtime,
    profile: profile.id,
  });
  return {
    profile: profile.id,
    loaded: results.flatMap((result) =>
      result.status === 'loaded' && result.id ? [result.id] : []
    ),
    failed: results.flatMap((result) =>
      result.status === 'failed'
        ? [{ id: result.id ?? result.module, error: new Error(result.error ?? '插件加载失败') }]
        : []
    ),
  };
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
