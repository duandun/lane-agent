// 开发期示例：只依赖宿主注入的 React 和 antd，不打包自己的副本。
export default {
  manifest: { id: 'lane.demo.view', version: '0.1.0', apiVersion: '1' },
  setup(api) {
    api.register({
      kind: 'demo-card',
      version: 1,
      surface: 'card',
      propsSchema: api.zod.object({ title: api.zod.string() }),
      render(props) {
        return api.React.createElement(
          api.ui.Card,
          { size: 'small', title: '第三方插件视图' },
          api.React.createElement(api.ui.Typography.Text, null, props.title)
        );
      },
    });

    // 用来验证单个视图抛错时的降级路径。
    api.register({
      kind: 'explode-card',
      version: 1,
      surface: 'card',
      propsSchema: api.zod.object({}),
      render() {
        throw new Error('demo view exploded');
      },
    });
  },
};
