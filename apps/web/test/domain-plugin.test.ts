import { describe, expect, it } from 'vitest';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { LaneMessage } from '@lane/lane-protocol';
import { blocksFromUIMessages } from '@core/lib/laneBlocks';
import { cardViewsOf, createViewRegistry, resolveView } from '@core/lib/views';
import { loadViewPlugins } from '@core/lib/viewPlugins';

const rendererPath = fileURLToPath(
  new URL('../../../examples/domain-plugin/dist/renderer.js', import.meta.url)
);

const descriptor = {
  kind: 'todo-card',
  version: 1,
  props: { title: 'Buy milk', done: false, total: 1 },
};

const message: LaneMessage = {
  id: 'a1',
  role: 'assistant',
  metadata: { created: 1 },
  parts: [
    {
      type: 'tool-todo_add',
      toolCallId: 't1',
      state: 'output-available',
      input: { title: 'Buy milk' },
      output: { title: 'Buy milk', done: false, total: 1 },
      toolMetadata: { laneViews: [descriptor] },
    } as any,
  ],
};

describe('domain 示例插件渲染端', () => {
  it('加载 renderer 后可按 kind 解析，并重放持久化描述符', async () => {
    const registry = createViewRegistry();
    const { results } = await loadViewPlugins(
      [{ module: pathToFileURL(rendererPath).href, id: 'lane.example.todo' }],
      { registry }
    );
    expect(results).toEqual([
      { id: 'lane.example.todo', module: pathToFileURL(rendererPath).href, status: 'loaded' },
    ]);

    const definition = resolveView(registry, descriptor);
    expect(definition).toMatchObject({ kind: 'todo-card', version: 1, surface: 'card' });
    expect(definition?.propsSchema?.safeParse({ title: 'x', done: true, total: 1 }).success).toBe(
      true
    );
    expect(definition?.propsSchema?.safeParse({ title: 1 }).success).toBe(false);

    const toolBlock = blocksFromUIMessages([message]).find((item) => item.kind === 'tool');
    if (!toolBlock || toolBlock.kind !== 'tool') throw new Error('缺少 tool block');
    expect(toolBlock.views).toEqual([descriptor]);
    expect(cardViewsOf(toolBlock, registry).map((view) => view.kind)).toEqual(['todo-card']);
  });
});
