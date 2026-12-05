// 把本示例的构建产物注册进内核的 lane.json；内核在启动时加载，不支持热加载。
import { Command } from 'commander';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '..');
const modulePath = join(root, 'dist', 'plugin.js');

function fail(message) {
  console.error(message);
  process.exit(1);
}

function defaultConfigPath() {
  if (process.env.LANE_CONFIG) return process.env.LANE_CONFIG;
  const home = homedir();
  const desktop =
    process.platform === 'darwin'
      ? join(home, 'Library', 'Application Support', 'lane-desktop', 'lane', 'lane.json')
      : process.platform === 'win32'
        ? join(process.env.APPDATA ?? home, 'lane-desktop', 'lane', 'lane.json')
        : join(home, '.config', 'lane-desktop', 'lane', 'lane.json');
  if (existsSync(desktop)) return desktop;
  return join(home, '.config', 'lane', 'lane.json');
}

/** 不带参数时逐步询问写入位置；非交互环境要求显式给参数。 */
async function promptTarget() {
  if (!process.stdin.isTTY) {
    console.error('非交互环境：请用 --config <path> 或 --project <dir> 指定写入位置\n');
    program.help({ error: true });
  }
  const fallback = defaultConfigPath();
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    console.log('步骤 1/2 · 选择写入位置');
    console.log(`  1) 全局配置（${fallback}）`);
    console.log('  2) 项目配置（<目录>/.lane/lane.json）');
    const scope = (await rl.question('选择 [1]: ')).trim() || '1';

    if (scope === '2') {
      console.log('步骤 2/2 · 项目目录');
      const dir = (await rl.question(`项目目录 [${process.cwd()}]: `)).trim();
      return join(resolve(dir || process.cwd()), '.lane', 'lane.json');
    }
    if (scope !== '1') fail('只能选择 1 或 2');

    console.log('步骤 2/2 · 配置文件');
    const path = (await rl.question(`配置文件 [${fallback}]: `)).trim();
    return path ? resolve(path) : fallback;
  } finally {
    rl.close();
  }
}

const program = new Command();
program
  .name('add')
  .description('把本示例的构建产物注册进内核的 lane.json')
  .helpOption('-h, --help', '显示帮助')
  .option('--config <path>', '指定配置文件；LANE_CONFIG 环境变量同样生效')
  .option('--project <dir>', '写入 <dir>/.lane/lane.json（项目层，优先级高于全局）')
  .addHelpText('after', '\n默认写入桌面端的 lane.json（存在时），否则 ~/.config/lane/lane.json。')
  .showHelpAfterError()
  .parse();

const options = program.opts();
if (options.config && options.project) fail('--config 与 --project 不能同时使用');

const target = options.config
  ? resolve(options.config)
  : options.project
    ? join(resolve(options.project), '.lane', 'lane.json')
    : await promptTarget();

if (!existsSync(modulePath)) fail(`找不到构建产物：${modulePath}\n先运行 bun run build`);

const imported = await import(pathToFileURL(modulePath).href);
const plugin = imported.default ?? imported;
const manifest = plugin?.manifest;
if (!manifest || typeof plugin.setup !== 'function') fail('产物默认导出不是 LanePlugin');
if (manifest.apiVersion !== '1') fail(`插件 apiVersion 必须是 1，实际是 ${manifest.apiVersion}`);
if (typeof manifest.id !== 'string' || !manifest.id) fail('manifest.id 不合法');
if (!Array.isArray(manifest.kinds) || manifest.kinds.length === 0) fail('manifest.kinds 不能为空');
const renderer = typeof manifest.renderer === 'string' ? manifest.renderer : undefined;

let config = {};
try {
  const raw = await readFile(target, 'utf8');
  config = JSON.parse(raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw);
} catch (error) {
  if (error.code !== 'ENOENT') {
    fail(`${target} 无法读取或不是合法 JSON，未修改：${error.message}`);
  }
}
if (!config || typeof config !== 'object' || Array.isArray(config)) {
  fail(`${target} 根节点不是对象，未修改`);
}

const plugins =
  config.plugins && typeof config.plugins === 'object' && !Array.isArray(config.plugins)
    ? config.plugins
    : (config.plugins = {});
const entries = Array.isArray(plugins.entries) ? plugins.entries : (plugins.entries = []);

const entry = { module: modulePath };

const index = entries.findIndex(
  (item) => item && typeof item === 'object' && item.module === modulePath
);
if (index >= 0) entries[index] = { ...entries[index], ...entry };
else entries.push(entry);

await mkdir(dirname(target), { recursive: true });
await writeFile(target, `${JSON.stringify(config, null, 2)}\n`, 'utf8');

console.log(`已加入 ${manifest.id}`);
console.log(`  配置：${target}`);
console.log(`  module：${modulePath}`);
if (renderer) {
  const remote = /^[a-z][a-z0-9+.-]*:\/\//i.test(renderer);
  const resolved =
    isAbsolute(renderer) || remote ? renderer : resolve(dirname(modulePath), renderer);
  console.log(`  renderer：${resolved}`);
  if (!remote && !existsSync(resolved)) console.warn('  警告：manifest.renderer 指向的文件不存在');
} else {
  console.log('  manifest 没有 renderer，只注册内核入口；视图会回退为通用卡片');
}
console.log('重启桌面端或内核后生效（插件在启动时加载，不支持热加载）。');
