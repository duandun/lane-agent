/** @jsx api.React.createElement */
/** @jsxFrag api.React.Fragment */
import type { ViewPlugin, ViewPluginApi } from '../../../templates/view-plugin/src/api';

/**
 * 示例领域插件的渲染端入口，使用 templates/view-plugin 的构建方式。
 * 不 import React/antd/zod；它们由宿主通过 api 注入。
 */
const plugin: ViewPlugin = {
  manifest: { id: 'lane.example.todo.view', version: '0.1.0', apiVersion: '1' },
  setup(api: ViewPluginApi) {
    api.register({
      kind: 'todo-card',
      version: 1,
      surface: 'card',
      propsSchema: api.zod.object({
        title: api.zod.string(),
        done: api.zod.boolean(),
        total: api.zod.number(),
      }),
      render(props) {
        const done = props.done === true;
        return (
          <api.ui.Card size="small" title={done ? '已完成' : '待办'}>
            <api.ui.Space direction="vertical">
              <api.ui.Typography.Text>{String(props.title ?? '')}</api.ui.Typography.Text>
              <api.ui.Tag color={done ? 'green' : 'blue'}>
                共 {String(props.total ?? 0)} 项
              </api.ui.Tag>
            </api.ui.Space>
          </api.ui.Card>
        );
      },
    });
  },
};

export default plugin;
