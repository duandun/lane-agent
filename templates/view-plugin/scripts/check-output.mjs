import { readFile } from 'node:fs/promises';

const file = new URL('../dist/plugin.js', import.meta.url);
const code = await readFile(file, 'utf8');

// 插件产物必须是单文件 ESM：React/antd/zod 由宿主注入，不能留下裸导入。
const banned = [
  /from\s+["']react["']/,
  /from\s+["']react\/jsx-runtime["']/,
  /from\s+["']antd["']/,
  /from\s+["']zod["']/,
  /import\s+["']react/,
];
for (const pattern of banned) {
  if (pattern.test(code)) {
    console.error(`插件产物包含裸导入：${pattern}`);
    process.exit(1);
  }
}

if (!code.includes('api.React.createElement')) {
  console.error('插件产物没有使用注入的 api.React.createElement，检查 @jsx pragma');
  process.exit(1);
}

console.log('plugin bundle ok');
