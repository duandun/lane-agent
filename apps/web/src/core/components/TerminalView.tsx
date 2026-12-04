import { CheckCircleFilled, CloseCircleFilled } from '@ant-design/icons';
import type { TerminalViewProps, ViewDescriptor } from '@lane/lane-protocol';
import type { ToolStatus } from '../lib/blocks';

/**
 * 终端卡片：命令作为标题，stdout / stderr 原样展示，退出码在头部。
 * 运行中没有输出时只显示命令和「运行中」。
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
    <div className="min-w-0 overflow-hidden rounded-xl border border-(--line) bg-(--panel)">
      <div className="flex items-center gap-2 border-b border-(--line) px-3.5 py-2.5 text-[13px]">
        <span className="shrink-0 font-mono text-(--muted)">$</span>
        <span className="min-w-0 flex-1 truncate font-mono text-(--text)" title={command}>
          {command}
        </span>
        <span className="ml-auto flex shrink-0 items-center gap-2 font-mono text-xs">
          {status === 'running' && <span className="text-(--accent)">运行中</span>}
          {code !== undefined ? (
            <span className={code === 0 ? 'text-[#2ea043]' : 'text-[#f85149]'}>exit {code}</span>
          ) : status === 'ok' ? (
            <CheckCircleFilled className="text-(--ok)" />
          ) : status === 'error' ? (
            <CloseCircleFilled className="text-(--err)" />
          ) : null}
        </span>
      </div>
      <div className="max-h-[360px] overflow-auto px-3 py-2 font-mono text-xs leading-[1.6] whitespace-pre-wrap wrap-break-word">
        {stdout}
        {stderr && (
          <span className="text-[#f85149]">
            {stdout && !stdout.endsWith('\n') ? '\n' : ''}
            {stderr}
          </span>
        )}
        {!hasOutput && (status === 'running' ? '' : '（无输出）')}
      </div>
    </div>
  );
}
