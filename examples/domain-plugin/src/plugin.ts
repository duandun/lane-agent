import { z } from 'zod';
import type { LanePlugin } from '@lane/lane-plugin';

/** 每个会话一份简单的内存待办；示例插件不持久化，重启后清空。 */
const todos = new Map<string, string[]>();

const AddInput = z.object({ title: z.string().min(1) });
const ClearInput = z.object({});

const TodoViewProps = z.object({
  title: z.string(),
  done: z.boolean(),
  total: z.number().int().nonnegative(),
});

/**
 * 领域插件示例：一个包同时声明 tool、view、policy、domain。
 * 工具负责执行，present 产出数据驱动视图；渲染组件在 renderer.tsx。
 */
const plugin: LanePlugin = {
  manifest: {
    id: 'lane.example.todo',
    version: '0.1.0',
    apiVersion: '1',
    kinds: ['tool', 'view', 'policy', 'domain'],
    renderer: './renderer.js',
    permissions: [],
  },
  setup: function (ctx) {
    ctx.policy.register({
      id: 'permission-mode',
      requiresApproval(
        tool: { name: string; requiresPermission: boolean },
        { permissionMode }: { permissionMode: 'read-only' | 'workspace' | 'full' }
      ) {
        if (!tool.requiresPermission || permissionMode === 'full') return false;
        if (tool.name === 'todo_clear') return true;
        return !(permissionMode === 'workspace' && (tool.name === 'write' || tool.name === 'edit'));
      },
    });

    ctx.views.register({
      kind: 'todo-card',
      version: 1,
      surface: 'card',
      propsSchema: TodoViewProps,
    });

    ctx.tools.register({
      name: 'todo_add',
      create: ({ sessionID }) => ({
        name: 'todo_add',
        description: 'Add an item to the current session todo list',
        schema: AddInput,
        requiresPermission: false,
        async execute(input) {
          const { title } = AddInput.parse(input);
          const key = sessionID ?? '';
          const list = todos.get(key) ?? [];
          list.push(title);
          todos.set(key, list);
          return { title, done: false, total: list.length };
        },
        present(_input, output) {
          if (!output || typeof output !== 'object') return [];
          const value = output as { title?: unknown; done?: unknown; total?: unknown };
          if (typeof value.title !== 'string') return [];
          return [
            {
              kind: 'todo-card',
              version: 1,
              props: {
                title: value.title,
                done: value.done === true,
                total: typeof value.total === 'number' ? value.total : 0,
              },
            },
          ];
        },
      }),
    });

    ctx.tools.register({
      name: 'todo_clear',
      create: ({ sessionID }) => ({
        name: 'todo_clear',
        description: 'Clear the current session todo list; requires approval in workspace mode',
        schema: ClearInput,
        requiresPermission: true,
        async execute() {
          const key = sessionID ?? '';
          const count = (todos.get(key) ?? []).length;
          todos.set(key, []);
          return { cleared: count };
        },
      }),
    });
  },
};

export default plugin;
