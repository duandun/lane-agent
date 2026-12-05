import type { ViewDescriptor } from '@lane/lane-protocol';
import type { TerminalViewProps } from '@lane/lane-views';
import type { ToolStatus } from '../lib/blocks';

/**
 * 终端视图：嵌在活动行里的紧凑输出，不再有独立卡片头部。
 * 命令、stderr 和退出码保持可见。
 */
export default function TerminalView({
  descriptor,
  status,
}: {
  descriptor: ViewDescriptor;
  status: ToolStatus;
}) {
  const { command, stdout = '', stderr = '', code } = descriptor.props as TerminalViewProps;
  const hasOutput = stdout.length > 0 || stderr.length > 0;

  return (
    <div className="min-w-0 py-1 font-mono text-xs leading-[1.6]">
      <div className="flex items-center gap-2">
        <span className="shrink-0 text-(--muted)">$</span>
        <span className="min-w-0 flex-1 truncate text-(--text)" title={command}>
          {command}
        </span>
        {code !== undefined ? (
          <span className={`shrink-0 ${code === 0 ? 'text-[#2ea043]' : 'text-[#f85149]'}`}>
            exit {code}
          </span>
        ) : status === 'running' ? (
          <span className="shrink-0 text-(--accent)">运行中</span>
        ) : null}
      </div>
      {hasOutput && (
        <div className="mt-1 whitespace-pre-wrap wrap-break-word">
          {stdout}
          {stderr && (
            <span className="text-[#f85149]">
              {stdout && !stdout.endsWith('\n') ? '\n' : ''}
              {stderr}
            </span>
          )}
        </div>
      )}
      {!hasOutput && status !== 'running' && <div className="mt-1 text-(--muted)">（无输出）</div>}
    </div>
  );
}
