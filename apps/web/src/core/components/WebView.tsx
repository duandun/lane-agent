import type { ViewDescriptor } from '@lane/lane-protocol';
import type { WebViewProps } from '@lane/lane-views';
import type { ToolStatus } from '../lib/blocks';

/**
 * Web 视图：嵌在活动行里的紧凑来源列表，不再有独立卡片头部。
 * 没有结构化来源时退回原始文本，空结果显示提示。
 */
export default function WebView({
  descriptor,
}: {
  descriptor: ViewDescriptor;
  status: ToolStatus;
}) {
  const view = descriptor.props as WebViewProps;

  return (
    <div className="min-w-0 py-1 text-xs leading-[1.6]">
      <div className="mb-1 text-(--muted)">{view.sources.length} 个来源</div>
      {view.sources.length > 0 ? (
        view.sources.map((source, index) => (
          <div key={`${source.url}:${index}`} className="mb-2 last:mb-0">
            {/^https?:\/\//.test(source.url) ? (
              <a
                href={source.url}
                target="_blank"
                rel="noreferrer"
                className="block truncate text-(--text) hover:text-(--accent)"
                title={source.title}
              >
                {source.title}
              </a>
            ) : (
              <div className="truncate text-(--text)">{source.title}</div>
            )}
            {source.url && (
              <div className="truncate font-mono text-[11px] text-(--accent)" title={source.url}>
                {source.url}
              </div>
            )}
            {source.snippet && (
              <div className="mt-0.5 line-clamp-2 whitespace-pre-wrap text-(--muted)">
                {source.snippet}
              </div>
            )}
          </div>
        ))
      ) : view.text ? (
        <pre className="font-mono whitespace-pre-wrap wrap-break-word text-(--muted)">
          {view.text}
        </pre>
      ) : (
        <div className="text-(--muted)">没有找到结果</div>
      )}
    </div>
  );
}
