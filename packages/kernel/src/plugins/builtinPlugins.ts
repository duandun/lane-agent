import type { LanePlugin } from '@lane/lane-plugin';
import {
  ApprovalViewPropsSchema,
  FileDiffViewPropsSchema,
  QuestionViewPropsSchema,
  SearchViewPropsSchema,
  TerminalViewPropsSchema,
  WebViewPropsSchema,
} from '@lane/lane-protocol';
import { makeQuestionTool, type AskForm } from '../tools/forms';
import { openAICompatibleModelAdapter } from '../agent/models';
import { permissionModePolicy } from '../agent/policy';
import { localSkillSource } from '../agent/skills';
import { sqliteStorageProvider } from '../storage/sqlite';
import { makeFileTools } from '../tools';
import { makeWebSearchTool } from '../tools/websearch';

/** 内置存储插件：SQLite provider；启动时由配置/profile 选择。 */
export function createSqliteStoragePlugin(): LanePlugin {
  return {
    manifest: {
      id: 'lane.storage.sqlite',
      version: '0.0.0',
      apiVersion: '1',
      kinds: ['storage'],
      permissions: ['fs.read', 'fs.write'],
    },
    setup(ctx) {
      ctx.storage.register(sqliteStorageProvider);
    },
  };
}

/** 内置文件工具插件：read/write/edit。工具工厂按请求的 workspace root 创建。 */
export function createFileToolsPlugin(): LanePlugin {
  return {
    manifest: {
      id: 'lane.tool.fs',
      version: '0.0.0',
      apiVersion: '1',
      kinds: ['tool', 'view'],
      permissions: ['fs.read', 'fs.write'],
    },
    setup(ctx) {
      for (const name of ['read', 'write', 'edit'] as const) {
        ctx.tools.register({
          name,
          create: ({ root }) => makeFileTools(root)[name],
        });
      }
      ctx.views.register({
        kind: 'file-diff',
        version: 1,
        surface: 'card',
        propsSchema: FileDiffViewPropsSchema,
      });
    },
  };
}

/** 内置 shell 工具插件：bash；命令在 workspace root 执行，需要审批。 */
export function createShellToolsPlugin(): LanePlugin {
  return {
    manifest: {
      id: 'lane.tool.shell',
      version: '0.0.0',
      apiVersion: '1',
      kinds: ['tool', 'view'],
      permissions: ['shell'],
    },
    setup(ctx) {
      ctx.tools.register({
        name: 'bash',
        create: ({ root }) => makeFileTools(root).bash,
      });
      ctx.views.register({
        kind: 'terminal',
        version: 1,
        surface: 'activity',
        propsSchema: TerminalViewPropsSchema,
      });
    },
  };
}

/** 内置权限策略插件：permissionMode 三档审批规则。 */
export function createPermissionPolicyPlugin(): LanePlugin {
  return {
    manifest: {
      id: 'lane.policy.permission-mode',
      version: '0.0.0',
      apiVersion: '1',
      kinds: ['policy', 'view'],
      permissions: [],
    },
    setup(ctx) {
      ctx.policy.register(permissionModePolicy);
      // 审批描述符由渲染端生成；这里注册元数据供诊断和版本对齐。
      ctx.views.register({
        kind: 'approval',
        version: 1,
        surface: 'card',
        propsSchema: ApprovalViewPropsSchema,
      });
    },
  };
}

/** 内置技能来源插件：~/.agents/skills 本地目录。 */
export function createLocalSkillPlugin(): LanePlugin {
  return {
    manifest: {
      id: 'lane.skill.local',
      version: '0.0.0',
      apiVersion: '1',
      kinds: ['skill-source'],
      permissions: ['fs.read', 'fs.write'],
    },
    setup(ctx) {
      ctx.skills.register(localSkillSource);
    },
  };
}

/** 内置模型插件：OpenAI 兼容 provider 的模型构造。 */
export function createOpenAICompatibleModelPlugin(): LanePlugin {
  return {
    manifest: {
      id: 'lane.model.openai-compatible',
      version: '0.0.0',
      apiVersion: '1',
      kinds: ['model'],
      permissions: ['net'],
    },
    setup(ctx) {
      ctx.models.register(openAICompatibleModelAdapter);
    },
  };
}

/** 内置 question 插件：只有本轮提供了表单回调时才解析出工具。 */
export function createQuestionToolPlugin(): LanePlugin {
  return {
    manifest: {
      id: 'lane.tool.question',
      version: '0.0.0',
      apiVersion: '1',
      kinds: ['tool', 'view'],
      permissions: [],
    },
    setup(ctx) {
      ctx.tools.register({
        name: 'question',
        create: ({ sessionID, askForm }) =>
          sessionID && askForm ? makeQuestionTool(sessionID, askForm as AskForm) : undefined,
      });
      ctx.views.register({
        kind: 'question',
        version: 1,
        surface: 'card',
        propsSchema: QuestionViewPropsSchema,
      });
    },
  };
}

/** 内置 web 搜索插件：按本轮配置选择 Exa / DeepSeek / 匿名免费层。 */
export function createWebSearchToolsPlugin(): LanePlugin {
  return {
    manifest: {
      id: 'lane.tool.web',
      version: '0.0.0',
      apiVersion: '1',
      kinds: ['tool', 'view'],
      permissions: ['net'],
    },
    setup(ctx) {
      ctx.tools.register({
        name: 'web_search',
        create: ({ webSearchKey, deepseekSearchKey }) =>
          makeWebSearchTool({ apiKey: webSearchKey, deepseekApiKey: deepseekSearchKey }),
      });
      ctx.views.register({
        kind: 'web',
        version: 1,
        surface: 'activity',
        propsSchema: WebViewPropsSchema,
      });
    },
  };
}

/** 内置搜索工具插件：grep/glob；只读，不触发审批。 */
export function createSearchToolsPlugin(): LanePlugin {
  return {
    manifest: {
      id: 'lane.tool.search',
      version: '0.0.0',
      apiVersion: '1',
      kinds: ['tool', 'view'],
      permissions: ['fs.read'],
    },
    setup(ctx) {
      for (const name of ['grep', 'glob'] as const) {
        ctx.tools.register({
          name,
          create: ({ root }) => makeFileTools(root)[name],
        });
      }
      ctx.views.register({
        kind: 'search',
        version: 1,
        surface: 'activity',
        propsSchema: SearchViewPropsSchema,
      });
    },
  };
}
