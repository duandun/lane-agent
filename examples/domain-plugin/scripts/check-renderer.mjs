import { readFile } from 'node:fs/promises';

const renderer = await readFile(new URL('../dist/renderer.js', import.meta.url), 'utf8');

// 渲染端产物必须是单文件 ESM：React/antd/zod 由宿主注入。
const banned = [
  /from\s+["']react["']/,
  /from\s+["']react\/jsx-runtime["']/,
  /from\s+["']antd["']/,
  /from\s+["']zod["']/,
  /import\s+["']react/,
];
for (const pattern of banned) {
  if (pattern.test(renderer)) {
    console.error(`renderer 包含裸导入：${pattern}`);
    process.exit(1);
  }
}
if (!renderer.includes('api.React.createElement')) {
  console.error('renderer 没有使用注入的 api.React.createElement，检查 JSX factory');
  process.exit(1);
}

const plugin = await readFile(new URL('../dist/plugin.js', import.meta.url), 'utf8');
if (!plugin.includes('export default')) {
  console.error('plugin 产物缺少默认导出');
  process.exit(1);
}

console.log('example bundles ok');
