export * from './contracts';
export * from './storage';
export * from './register';

export type { Disposer } from './lifecycle';
export type { ViewSurface } from '@lane/lane-protocol';

export {
  PLUGIN_API_VERSION,
  PermissionSchema,
  PluginKindSchema,
  PluginManifestSchema,
  allowsCapability,
} from './manifest';
export type { Permission, PluginKind, PluginManifest } from './manifest';

export type {
  Logger,
  ToolContext,
  PluginTool,
  AskForm,
  ToolRuntimeContext,
  ModelAdapter,
  ToolRegistration,
  KernelViewDefinition,
  PluginContext,
  LanePlugin,
  PluginProfile,
  ProfileLoadResult,
  ProfileLoadOptions,
} from './types';

export { createPluginHost } from './host';
export type { PluginHost, PluginLoadResult } from './host';
export type { PluginSnapshot, PluginSnapshotEntry } from './diagnostics';
export type { PluginStatus } from './entry';

export { loadPlugins, loadProfilePlugins } from './loader';
export { mergePluginConfig } from './config';
export type { LoadPluginsOptions, PluginSource, PluginSourceResult } from './loader';
