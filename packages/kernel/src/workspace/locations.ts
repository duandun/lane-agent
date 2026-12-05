import { realpath, stat } from 'node:fs/promises';
import { isAbsolute } from 'node:path';

export class LocationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'LocationError';
  }
}

/** 规范化工作区目录：必须是存在的绝对路径，返回 realpath。 */
export async function resolveLocation(input: string): Promise<string> {
  if (!isAbsolute(input)) throw new LocationError('工作区必须是绝对路径');
  let info;
  try {
    info = await stat(input);
  } catch {
    throw new LocationError('工作区不存在');
  }
  if (!info.isDirectory()) throw new LocationError('工作区不是目录');
  try {
    return await realpath(input);
  } catch {
    throw new LocationError('工作区不可访问');
  }
}
