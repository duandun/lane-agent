import type { Client } from './client';

/** 和内核分片上传的上限保持一致。 */
export const MAX_ATTACHMENT_BYTES = 100 * 1024 * 1024;

/** 同名文件已存在时追加序号，避免覆盖工作目录里的现有文件。 */
export function uniqueName(existing: Set<string>, name: string): string {
  if (!existing.has(name)) return name;
  const dot = name.lastIndexOf('.');
  const base = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : '';
  let index = 1;
  while (existing.has(`${base} (${index})${ext}`)) index += 1;
  return `${base} (${index})${ext}`;
}

export type AttachmentUpload = {
  uid: string;
  name: string;
  data: Uint8Array;
};

/** 把新附件写入工作目录；saved 记录已写入的文件名，供调用方复用。 */
export async function saveAttachments({
  client,
  location,
  files,
  saved,
}: {
  client: Pick<Client, 'file'>;
  location?: string;
  files: AttachmentUpload[];
  saved: Map<string, string>;
}): Promise<void> {
  if (!files.length) return;
  const entries = (await client.file.list(location ? { location } : undefined)).entries;
  const existing = new Set(entries.map((entry) => entry.name));
  for (const file of files) {
    if (file.data.byteLength > MAX_ATTACHMENT_BYTES) {
      throw new Error(`文件 ${file.name} 超过 100MB`);
    }
    const name = uniqueName(existing, file.name);
    await client.file.upload({
      ...(location ? { location } : {}),
      path: name,
      data: file.data,
    });
    existing.add(name);
    saved.set(file.uid, name);
  }
}
