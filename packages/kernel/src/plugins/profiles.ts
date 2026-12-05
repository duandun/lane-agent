import type { LanePlugin, PluginProfile } from '@lane/lane-plugin';
import { SQLITE_STORAGE_ID } from '../storage/sqlite';
import {
  createFileToolsPlugin,
  createLocalSkillPlugin,
  createOpenAICompatibleModelPlugin,
  createPermissionPolicyPlugin,
  createQuestionToolPlugin,
  createSearchToolsPlugin,
  createShellToolsPlugin,
  createSqliteStoragePlugin,
  createWebSearchToolsPlugin,
} from './builtinPlugins';

/** 首批内置 profile；hosted-sandbox 只预留结构，不在这里实现。 */
export type BuiltinProfileID = 'desktop-local' | 'headless' | 'test';

export const BUILTIN_PROFILE_IDS: BuiltinProfileID[] = ['desktop-local', 'headless', 'test'];

const fileTools = (): LanePlugin[] => [createFileToolsPlugin(), createSearchToolsPlugin()];
const modelAndPolicy = (): LanePlugin[] => [
  createOpenAICompatibleModelPlugin(),
  createPermissionPolicyPlugin(),
];

/**
 * 内置 profile：
 * - desktop-local：与现有桌面/浏览器行为等价；
 * - headless：无表单的自动化组合，保留本地技能来源；
 * - test：最小工具集，假模型/假插件由测试额外注入。
 */
export function builtinProfile(id: BuiltinProfileID): PluginProfile {
  if (id === 'headless') {
    return {
      id,
      storage: SQLITE_STORAGE_ID,
      plugins: [
        ...fileTools(),
        createShellToolsPlugin(),
        createWebSearchToolsPlugin(),
        ...modelAndPolicy(),
        createLocalSkillPlugin(),
        createSqliteStoragePlugin(),
      ],
    };
  }
  if (id === 'test') {
    return {
      id,
      storage: SQLITE_STORAGE_ID,
      plugins: [...fileTools(), ...modelAndPolicy(), createSqliteStoragePlugin()],
    };
  }
  return {
    id,
    storage: SQLITE_STORAGE_ID,
    plugins: [
      ...fileTools(),
      createShellToolsPlugin(),
      createWebSearchToolsPlugin(),
      createQuestionToolPlugin(),
      ...modelAndPolicy(),
      createLocalSkillPlugin(),
      createSqliteStoragePlugin(),
    ],
  };
}

/** 按 id 取内置 profile；未知 id 返回 undefined，由调用方报错。 */
export function resolveBuiltinProfile(id: string): PluginProfile | undefined {
  return BUILTIN_PROFILE_IDS.includes(id as BuiltinProfileID)
    ? builtinProfile(id as BuiltinProfileID)
    : undefined;
}
