import { z } from 'zod';

export const FileEntrySchema = z.object({
  name: z.string(),
  path: z.string(),
  dir: z.boolean(),
});
export type FileEntry = z.infer<typeof FileEntrySchema>;

export const FileListResponseSchema = z.object({ entries: z.array(FileEntrySchema) });
export type FileListResponse = z.infer<typeof FileListResponseSchema>;

/** base64 编码的文件字节。 */
export const FileBytesSchema = z.object({ data: z.string() });
export type FileBytes = z.infer<typeof FileBytesSchema>;
