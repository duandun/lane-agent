import {
  CheckCircleFilled,
  CloseCircleFilled,
  FileSearchOutlined,
  FolderOpenOutlined,
} from '@ant-design/icons';
import type { SearchViewProps, ViewDescriptor } from '@lane/lane-protocol';
import FileTypeIcon from './FileTypeIcon';
import type { ToolStatus } from '../lib/blocks';

/**
 * 搜索卡片：grep 按文件分组展示行号和文本，glob 展示路径列表。
 * 头部显示模式和总数；空结果也有可读提示。
 */
export default function SearchView({
  descriptor,
  status,
}: {
  descriptor: ViewDescriptor;
  status: ToolStatus;
}) {
  const view = descriptor.props as SearchViewProps;
  const label = view.pattern;
  const count = view.total;

  return (
    <div className="min-w-0 overflow-hidden rounded-xl border border-(--line) bg-(--panel)">
      <div className="flex items-center gap-2 border-b border-(--line) px-3.5 py-2.5 text-[13px]">
        <span className="shrink-0 text-(--muted)">
          {view.mode === 'grep' ? <FileSearchOutlined /> : <FolderOpenOutlined />}
        </span>
        <span className="shrink-0 text-(--muted)">{view.mode}</span>
        <span className="min-w-0 flex-1 truncate font-mono text-(--text)" title={label}>
          {label}
        </span>
        <span className="ml-auto flex shrink-0 items-center gap-2 font-mono text-xs text-(--muted)">
          {status === 'running' ? (
            <span className="text-(--accent)">运行中</span>
          ) : status === 'ok' ? (
            <CheckCircleFilled className="text-(--ok)" />
          ) : status === 'error' ? (
            <CloseCircleFilled className="text-(--err)" />
          ) : null}
          {count} {view.mode === 'grep' ? '处' : '个文件'}
        </span>
      </div>
      <div className="max-h-[360px] overflow-auto px-3 py-2 font-mono text-xs leading-[1.7]">
        {view.mode === 'grep' ? <GrepRows view={view} /> : <GlobRows view={view} />}
      </div>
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
          <div className="flex items-center gap-1.5 text-(--muted)">
            <FileTypeIcon name={path} className="shrink-0 text-[12px]" />
            <span className="min-w-0 truncate" title={path}>
              {path}
            </span>
          </div>
          {matches.map((match) => (
            <div key={`${match.line}`} className="flex gap-2 pl-4">
              <span className="w-8 shrink-0 text-right text-(--muted)">{match.line}</span>
              <span className="min-w-0 whitespace-pre-wrap wrap-break-word text-(--text)">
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
        <div key={file} className="flex items-center gap-1.5">
          <FileTypeIcon name={file} className="shrink-0 text-[12px] text-(--muted)" />
          <span className="min-w-0 truncate" title={file}>
            {file}
          </span>
        </div>
      ))}
    </>
  );
}
