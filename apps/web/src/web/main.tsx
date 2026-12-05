import { createRoot } from 'react-dom/client';
import { viewRegistry } from '@core/components/ViewRenderer';
import { loadViewPlugins } from '@core/lib/viewPlugins';
import App from './App';
import '@core/lib/socket';
import '@core/styles.css';

const container = document.getElementById('root');
if (!container) throw new Error('#root missing');
const root = createRoot(container);

/** 开发期从 VITE_LANE_VIEW_PLUGINS（逗号分隔的模块 URL）加载第三方视图插件。 */
async function start() {
  const modules = String(import.meta.env.VITE_LANE_VIEW_PLUGINS ?? '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
  if (import.meta.env.DEV && modules.length > 0) {
    const { results } = await loadViewPlugins(
      modules.map((module) => ({ module })),
      { registry: viewRegistry }
    );
    for (const result of results) {
      if (result.status === 'failed') {
        console.warn(`[view-plugin] ${result.module} 加载失败：${result.error}`);
      }
    }
  }
  root.render(<App />);
}

void start();
