import type { LanePlugin } from '@lane/lane-plugin';
import { makeFileTools } from './tools';

/** 内置文件工具插件：read/write/edit。工具工厂按请求的 workspace root 创建。 */
export function createFileToolsPlugin(): LanePlugin {
  return {
    manifest: {
      id: 'lane.tool.fs',
      version: '0.0.0',
      apiVersion: '1',
      kind: 'tool',
      permissions: ['fs.read', 'fs.write'],
    },
    setup(ctx) {
      for (const name of ['read', 'write', 'edit'] as const) {
        ctx.tools.register({
          name,
          create: ({ root }) => makeFileTools(root)[name],
        });
      }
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
      kind: 'tool',
      permissions: ['shell'],
    },
    setup(ctx) {
      ctx.tools.register({
        name: 'bash',
        create: ({ root }) => makeFileTools(root).bash,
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
      kind: 'tool',
      permissions: ['fs.read'],
    },
    setup(ctx) {
      for (const name of ['grep', 'glob'] as const) {
        ctx.tools.register({
          name,
          create: ({ root }) => makeFileTools(root)[name],
        });
      }
    },
  };
}
