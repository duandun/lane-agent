import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';

/** 测试前构建 examples 下的示例插件，保证集成测试使用和文档一致的产物。 */
export default function setup(): void {
  for (const dir of ['examples/domain-plugin', 'examples/weather-plugin']) {
    execFileSync('bun', ['run', 'build'], {
      cwd: resolve(import.meta.dirname, dir),
      stdio: 'inherit',
    });
  }
}
