import { readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';

// electron-builder 的 Arch 枚举：ia32=0, x64=1, armv7l=2, arm64=3, universal=4
const ARCH = { 0: 'ia32', 1: 'x64', 2: 'armv7l', 3: 'arm64' };

/** 每个安装包只保留当前平台/架构需要的 agent-desktop 二进制。 */
export default async function afterPack({ appOutDir, electronPlatformName, arch, packager }) {
  const dir = join(packager.getResourcesDir(appOutDir), 'agent-desktop', 'bin');
  const keep =
    arch === 4
      ? [`${electronPlatformName}-x64`, `${electronPlatformName}-arm64`]
      : [`${electronPlatformName}-${ARCH[arch]}`];
  for (const file of await readdir(dir)) {
    if (!keep.some((suffix) => file.includes(suffix))) {
      await rm(join(dir, file), { recursive: true, force: true });
    }
  }
}
