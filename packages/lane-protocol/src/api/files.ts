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

/** 分片上传：先建任务，再逐片追加，最后 complete 落到工作区。 */
export const FileUploadStartSchema = z.object({ path: z.string().min(1) });
export type FileUploadStart = z.infer<typeof FileUploadStartSchema>;

export const FileUploadChunkSchema = z.object({
  index: z.number().int().nonnegative(),
  data: z.string().min(1),
});
export type FileUploadChunk = z.infer<typeof FileUploadChunkSchema>;

export type FileUploadComplete = { path: string; size: number };
