/** @jsx api.React.createElement */
/** @jsxFrag api.React.Fragment */
import type { ViewPlugin, ViewPluginApi } from './api';

/**
 * 示例插件：注册一个卡片视图。
 * JSX 必须写在 setup/render 内部，因为宿主把 React 注入在 `api` 上。
 */
const plugin: ViewPlugin = {
  manifest: { id: 'lane.example.hello', version: '0.1.0', apiVersion: '1' },
  setup(api: ViewPluginApi) {
    api.register({
      kind: 'hello-card',
      version: 1,
      surface: 'card',
      propsSchema: api.zod.object({ title: api.zod.string() }),
      render(props) {
        return (
          <api.ui.Card size="small" title="Hello">
            <api.ui.Typography.Text>{String(props.title ?? '')}</api.ui.Typography.Text>
          </api.ui.Card>
        );
      },
    });
  },
};

export default plugin;
