#!/usr/bin/env bun
// 视图插件构建检查：renderer 不能留下 react/antd/zod 裸导入，产物要有默认导出。
// 用法：bun scripts/check-output.mjs --renderer dist/renderer.js [--plugin dist/plugin.js]
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';

function fail(message) {
  console.error(message);
  process.exit(1);
}

let renderer;
let plugin;
const args = process.argv.slice(2);
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--renderer') renderer = args[++i];
  else if (args[i] === '--plugin') plugin = args[++i];
  else fail(`未知参数：${args[i]}`);
}
if (!renderer && !plugin) {
  fail('用法：check-output.mjs --renderer <file> [--plugin <file>]');
}

// 插件产物必须是单文件 ESM：React/antd/zod 由宿主注入。
const banned = [
  /from\s+["']react["']/,
  /from\s+["']react\/jsx-runtime["']/,
  /from\s+["']antd["']/,
  /from\s+["']zod["']/,
  /import\s+["']react/,
];
if (renderer) {
  const code = await readFile(resolve(renderer), 'utf8');
  for (const pattern of banned) {
    if (pattern.test(code)) fail(`renderer 包含裸导入：${pattern}`);
  }
  if (!code.includes('api.React.createElement')) {
    fail('renderer 没有使用注入的 api.React.createElement，检查 JSX factory');
  }
}

if (plugin) {
  const code = await readFile(resolve(plugin), 'utf8');
  if (!code.includes('export default')) fail('plugin 产物缺少默认导出');
}

console.log('plugin bundles ok');
