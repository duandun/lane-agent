import { CheckCircleFilled, CloseCircleFilled, GlobalOutlined } from '@ant-design/icons';
import type { ViewDescriptor, WebViewProps } from '@lane/lane-protocol';
import type { ToolStatus } from '../lib/blocks';

/**
 * 网页搜索卡片：查询作为标题，来源按标题/URL/摘要展示。
 * 空结果显示可读提示；只有原始文本时退回等宽文本块。
 */
export default function WebView({
  descriptor,
  status,
}: {
  descriptor: ViewDescriptor;
  status: ToolStatus;
}) {
  const view = descriptor.props as WebViewProps;

  return (
    <div className="min-w-0 overflow-hidden rounded-xl border border-(--line) bg-(--panel)">
      <div className="flex items-center gap-2 border-b border-(--line) px-3.5 py-2.5 text-[13px]">
        <span className="shrink-0 text-(--muted)">
          <GlobalOutlined />
        </span>
        <span className="shrink-0 text-(--muted)">web_search</span>
        <span className="min-w-0 flex-1 truncate font-mono text-(--text)" title={view.query}>
          {view.query}
        </span>
        <span className="ml-auto flex shrink-0 items-center gap-2 font-mono text-xs text-(--muted)">
          {status === 'running' ? (
            <span className="text-(--accent)">运行中</span>
          ) : status === 'ok' ? (
            <CheckCircleFilled className="text-(--ok)" />
          ) : status === 'error' ? (
            <CloseCircleFilled className="text-(--err)" />
          ) : null}
          {view.sources.length} 个来源
        </span>
      </div>
      <div className="max-h-[360px] overflow-auto px-3.5 py-2.5">
        {view.sources.length > 0 ? (
          view.sources.map((source, index) => (
            <div key={`${source.url}:${index}`} className="mb-2.5 last:mb-0">
              {/^https?:\/\//.test(source.url) ? (
                <a
                  href={source.url}
                  target="_blank"
                  rel="noreferrer"
                  className="block truncate text-[13px] font-medium text-(--text) hover:text-(--accent)"
                  title={source.title}
                >
                  {source.title}
                </a>
              ) : (
                <div className="truncate text-[13px] font-medium text-(--text)">{source.title}</div>
              )}
              {source.url && (
                <div className="truncate font-mono text-[11px] text-(--accent)" title={source.url}>
                  {source.url}
                </div>
              )}
              {source.snippet && (
                <div className="mt-0.5 line-clamp-3 text-xs leading-[1.6] whitespace-pre-wrap text-(--muted)">
                  {source.snippet}
                </div>
              )}
            </div>
          ))
        ) : view.text ? (
          <pre className="font-mono text-xs leading-[1.6] whitespace-pre-wrap wrap-break-word text-(--muted)">
            {view.text}
          </pre>
        ) : (
          <div className="text-xs text-(--muted)">没有找到结果</div>
        )}
      </div>
    </div>
  );
}
