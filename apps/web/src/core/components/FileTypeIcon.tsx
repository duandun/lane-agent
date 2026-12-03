import type { ReactElement } from 'react';
import {
  CodeOutlined,
  FileExcelFilled,
  FileImageFilled,
  FileMarkdownFilled,
  FileOutlined,
  FilePdfFilled,
  FilePptFilled,
  FileTextOutlined,
  FileWordFilled,
  FileZipFilled,
  JavaOutlined,
  JavaScriptOutlined,
  PythonOutlined,
  SoundFilled,
  VideoCameraFilled,
} from '@ant-design/icons';

/** 按扩展名分组，颜色和 @ant-design/x 的 FileCard 保持一致。 */
const GROUPS: Array<{ exts: string[]; icon: ReactElement; color: string }> = [
  { exts: ['pdf'], icon: <FilePdfFilled />, color: '#ff4d4f' },
  { exts: ['doc', 'docx'], icon: <FileWordFilled />, color: '#1677ff' },
  { exts: ['xls', 'xlsx', 'csv'], icon: <FileExcelFilled />, color: '#22b35e' },
  { exts: ['ppt', 'pptx'], icon: <FilePptFilled />, color: '#ff6e31' },
  { exts: ['md', 'mdx', 'markdown'], icon: <FileMarkdownFilled />, color: '#8c8c8c' },
  {
    exts: ['png', 'jpg', 'jpeg', 'gif', 'bmp', 'webp', 'svg', 'jfif'],
    icon: <FileImageFilled />,
    color: '#8c8c8c',
  },
  { exts: ['zip', 'rar', '7z', 'tar', 'gz'], icon: <FileZipFilled />, color: '#fab714' },
  {
    exts: ['mp4', 'avi', 'mov', 'wmv', 'flv', 'mkv'],
    icon: <VideoCameraFilled />,
    color: '#ff4d4f',
  },
  { exts: ['mp3', 'wav', 'flac', 'ape', 'aac', 'ogg'], icon: <SoundFilled />, color: '#ff6e31' },
  { exts: ['js', 'jsx'], icon: <JavaScriptOutlined />, color: '#fab714' },
  { exts: ['java'], icon: <JavaOutlined />, color: '#1677ff' },
  { exts: ['py'], icon: <PythonOutlined />, color: '#fab714' },
  {
    exts: [
      'ts',
      'tsx',
      'go',
      'rs',
      'c',
      'h',
      'cpp',
      'hpp',
      'cs',
      'rb',
      'php',
      'swift',
      'kt',
      'sh',
      'bash',
      'zsh',
      'sql',
      'json',
      'yml',
      'yaml',
      'toml',
      'xml',
      'html',
      'css',
      'scss',
      'less',
    ],
    icon: <CodeOutlined />,
    color: '#8c8c8c',
  },
  { exts: ['txt', 'log'], icon: <FileTextOutlined />, color: '#8c8c8c' },
];

const DEFAULT = { icon: <FileOutlined />, color: '#8c8c8c' };

/** 文件类型图标：按扩展名选图标和颜色，未知类型用通用文件图标。 */
export default function FileTypeIcon({ name, className }: { name: string; className?: string }) {
  const ext = name.split('.').pop()?.toLowerCase() ?? '';
  const { icon, color } = GROUPS.find((group) => group.exts.includes(ext)) ?? DEFAULT;
  return (
    <span className={className} style={{ color }} aria-hidden="true">
      {icon}
    </span>
  );
}
