import { FileSearchOutlined, FolderOpenOutlined } from '@ant-design/icons';
import type { ViewDescriptor } from '@lane/lane-protocol';
import type { SearchViewProps } from '@lane/lane-views';
import FileTypeIcon from './FileTypeIcon';
import type { ToolStatus } from '../lib/blocks';

/**
 * 搜索视图：嵌在活动行里的紧凑结果，不再有独立卡片头部。
 * 头部只保留总数；grep 按文件分组，glob 展示路径列表。
 */
export default function SearchView({
  descriptor,
}: {
  descriptor: ViewDescriptor;
  status: ToolStatus;
}) {
  const view = descriptor.props as SearchViewProps;

  return (
    <div className="min-w-0 py-1 text-xs leading-[1.7]">
      <div className="mb-1 flex items-center gap-1.5 text-(--muted)">
        {view.mode === 'grep' ? <FileSearchOutlined /> : <FolderOpenOutlined />}
        <span>
          {view.total} {view.mode === 'grep' ? '处' : '个文件'}
        </span>
      </div>
      {view.mode === 'grep' ? <GrepRows view={view} /> : <GlobRows view={view} />}
    </div>
  );
}

function GrepRows({ view }: { view: Extract<SearchViewProps, { mode: 'grep' }> }) {
  if (view.matches.length === 0) {
    return <div className="text-(--muted)">无匹配</div>;
  }

  const groups = new Map<string, typeof view.matches>();
  for (const match of view.matches) {
    const list = groups.get(match.path);
    if (list) list.push(match);
    else groups.set(match.path, [match]);
  }

  return (
    <>
      {[...groups].map(([path, matches]) => (
        <div key={path} className="mb-1.5 last:mb-0">
          <div className="flex items-center gap-1.5 font-mono text-(--muted)">
            <FileTypeIcon name={path} className="shrink-0 text-[12px]" />
            <span className="min-w-0 truncate" title={path}>
              {path}
            </span>
          </div>
          {matches.map((match) => (
            <div key={`${match.line}`} className="flex gap-2 pl-4">
              <span className="w-8 shrink-0 text-right font-mono text-(--muted)">{match.line}</span>
              <span className="min-w-0 whitespace-pre-wrap wrap-break-word font-mono text-(--text)">
                {match.text}
              </span>
            </div>
          ))}
        </div>
      ))}
    </>
  );
}

function GlobRows({ view }: { view: Extract<SearchViewProps, { mode: 'glob' }> }) {
  if (view.files.length === 0) {
    return <div className="text-(--muted)">没有匹配的文件</div>;
  }

  return (
    <>
      {view.files.map((file) => (
        <div key={file} className="flex items-center gap-1.5 font-mono">
          <FileTypeIcon name={file} className="shrink-0 text-[12px] text-(--muted)" />
          <span className="min-w-0 truncate" title={file}>
            {file}
          </span>
        </div>
      ))}
    </>
  );
}
