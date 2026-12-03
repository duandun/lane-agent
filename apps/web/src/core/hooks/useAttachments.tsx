import { useRef, useState, type ComponentRef } from 'react';
import type { UploadFile } from 'antd';
import { Attachments } from '@ant-design/x';
import { saveAttachments, type AttachmentUpload } from '../lib/attachments';
import type { Client } from '../lib/client';

/**
 * 附件上传：选择阶段只保留文件，发送时统一写入工作目录并返回文件清单。
 */
export function useAttachments({
  client,
  location,
  disabled,
}: {
  client: Client;
  location?: string;
  disabled?: boolean;
}) {
  const [files, setFiles] = useState<UploadFile[]>([]);
  const attachmentsRef = useRef<ComponentRef<typeof Attachments>>(null);
  const savedNames = useRef(new Map<string, string>());

  const header = (
    <Attachments
      ref={attachmentsRef}
      items={files}
      disabled={disabled}
      beforeUpload={() => false}
      onChange={({ fileList }) => setFiles(fileList)}
      // 上传入口由 AttachmentButton 触发，这里只展示已选文件卡片。
      styles={{ placeholder: { display: 'none' } }}
    />
  );

  /** 发送时把附件写入工作目录，返回要追加到 prompt 末尾的文件清单。 */
  async function commit(): Promise<string> {
    const pending: AttachmentUpload[] = [];
    for (const item of files) {
      if (savedNames.current.has(item.uid)) continue;
      const file = item.originFileObj;
      if (!file) continue;
      pending.push({
        uid: item.uid,
        name: file.name,
        data: new Uint8Array(await file.arrayBuffer()),
      });
    }
    await saveAttachments({ client, location, files: pending, saved: savedNames.current });
    const saved = files.flatMap((item) => savedNames.current.get(item.uid) ?? []);
    return saved.length
      ? `\n\n已上传到工作目录：${saved.map((name) => `\`${name}\``).join('、')}`
      : '';
  }

  function clear() {
    setFiles([]);
    savedNames.current.clear();
  }

  return {
    header,
    open: () => attachmentsRef.current?.select({ multiple: true }),
    commit,
    clear,
  };
}
