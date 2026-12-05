import { useRef, useState, type CSSProperties } from 'react';
import { App as AntdApp, Button, Dropdown, Input, Modal } from 'antd';
import {
  DeleteOutlined,
  EditOutlined,
  EllipsisOutlined,
  FolderAddOutlined,
  FolderOpenOutlined,
  FolderOutlined,
  PlusOutlined,
} from '@ant-design/icons';
import type { SessionInfo } from '@lane/lane-protocol';
import type { StoreApi } from 'zustand/vanilla';
import type { WorkspaceSessions } from '../hooks/useWorkspaces';
import { chatScopeContainer } from '../lib/chatScope';
import { useSessionMetas } from '../hooks/useSessionChats';
import type { SessionStoreState } from '../lib/sessionStore';
import type { Workspace } from '../lib/workspaces';

/** 会话更新时间：一周内用相对时间，更早显示日期。 */
function timeAgo(ms: number): string {
  const diff = Date.now() - ms;
  if (diff < 60_000) return '刚刚';
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`;
  if (diff < 7 * 86_400_000) return `${Math.floor(diff / 86_400_000)} 天前`;
  const date = new Date(ms);
  return `${date.getMonth() + 1}-${date.getDate()}`;
}

/** 工作区显示名：项目名优先，没有就用目录的最后一段。 */
function workspaceName(project: Workspace): string {
  const name = project.name?.trim();
  if (name) return name;
  return project.canonical.split(/[\\/]/).filter(Boolean).pop() || project.canonical;
}

/**
 * 单行标题：放不下时显示省略号，悬停后横向滚动展示完整内容。
 * 只有实际溢出才启动动画，距离和时长按多出的宽度计算。
 */
function MarqueeText({ text, className = '' }: { text: string; className?: string }) {
  const host = useRef<HTMLSpanElement>(null);
  const content = useRef<HTMLSpanElement>(null);
  const [marquee, setMarquee] = useState<{
    width: number;
    distance: number;
    duration: number;
  } | null>(null);

  function start() {
    if (!host.current || !content.current) return;
    const width = content.current.scrollWidth;
    const distance = width - host.current.clientWidth;
    if (distance <= 1) return;
    setMarquee({ width, distance, duration: Math.max(2, distance / 40) });
  }

  return (
    <span
      ref={host}
      className={`block min-w-0 overflow-hidden ${className}`}
      onMouseEnter={start}
      onMouseLeave={() => setMarquee(null)}
    >
      <span
        ref={content}
        className="marquee-text block truncate"
        style={
          marquee
            ? ({
                width: marquee.width,
                animation: `marquee-scroll ${marquee.duration}s ease-in-out infinite alternate`,
                '--marquee-distance': `-${marquee.distance}px`,
              } as CSSProperties)
            : undefined
        }
      >
        {text}
      </span>
    </span>
  );
}

type Renaming =
  { kind: 'session'; id: string; projectID: string } | { kind: 'workspace'; id: string };

/**
 * 左侧历史：工作区（项目目录）→ 展开后的会话。
 * 桌面端常驻侧栏，窄屏放进 Drawer。
 */
export default function SessionList({
  projects,
  sessions,
  expanded,
  currentProjectID,
  currentSessionID,
  sessionStore,
  onToggle,
  onLoadMore,
  onSelect,
  onNew,
  onRenameSession,
  onDeleteSession,
  onRenameWorkspace,
  onRevealWorkspace,
  onAddWorkspace,
}: {
  projects: Workspace[];
  sessions: Record<string, WorkspaceSessions>;
  expanded: string[];
  currentProjectID: string | null;
  currentSessionID: string | null;
  /** 会话 store，用来订阅每个会话的运行态（运行中/错误）。 */
  sessionStore: StoreApi<SessionStoreState>;
  onToggle: (projectID: string) => void;
  onLoadMore: (projectID: string) => void;
  onSelect: (session: SessionInfo) => void;
  onNew: (project: Workspace) => void;
  onRenameSession: (id: string, title: string, projectID: string) => Promise<void>;
  onDeleteSession: (id: string, projectID: string) => Promise<void>;
  onRenameWorkspace: (projectID: string, name: string) => Promise<void>;
  /** 浏览器版没有 appBridge，传 undefined 时隐藏这一项。 */
  onRevealWorkspace?: (directory: string) => void;
  /** 选择目录并加入工作区列表；浏览器版不传，隐藏按钮。 */
  onAddWorkspace?: () => Promise<void> | void;
}) {
  const { modal } = AntdApp.useApp();
  const [renaming, setRenaming] = useState<Renaming | null>(null);
  const [title, setTitle] = useState('');
  const [saving, setSaving] = useState(false);
  const [openMenuID, setOpenMenuID] = useState<string | null>(null);
  const metas = useSessionMetas(sessionStore);

  function startRenameSession(session: SessionInfo) {
    setRenaming({ kind: 'session', id: session.id, projectID: session.location });
    setTitle(session.title?.trim() || '');
  }

  function startRenameWorkspace(project: Workspace) {
    setRenaming({ kind: 'workspace', id: project.id });
    setTitle(workspaceName(project));
  }

  async function submitRename() {
    const value = title.trim();
    if (!renaming || !value) return;
    setSaving(true);
    try {
      if (renaming.kind === 'session')
        await onRenameSession(renaming.id, value, renaming.projectID);
      else await onRenameWorkspace(renaming.id, value);
      setRenaming(null);
    } finally {
      setSaving(false);
    }
  }

  function confirmDelete(session: SessionInfo) {
    modal.confirm({
      title: '删除会话',
      content: `「${session.title?.trim() || '未命名会话'}」及其全部消息会被删除，无法恢复。`,
      okText: '删除',
      okButtonProps: { danger: true },
      cancelText: '取消',
      centered: true,
      getContainer: chatScopeContainer,
      onOk: () => onDeleteSession(session.id, session.location),
    });
  }

  return (
    <div className="flex h-full min-h-0 flex-col bg-(--panel)">
      <div className="flex items-center justify-between pt-3 pr-2 pb-1 pl-3">
        <span className="text-[11px] text-(--muted)">工作区</span>
        {onAddWorkspace && (
          <Button
            type="text"
            size="small"
            title="新建项目目录"
            aria-label="新建项目目录"
            icon={<FolderAddOutlined />}
            onClick={() => void onAddWorkspace()}
          />
        )}
      </div>
      <div className="min-h-0 flex-1 space-y-0.5 overflow-y-auto px-2 pt-1 pb-2">
        {projects.map((project) => {
          const open = expanded.includes(project.id);
          const bucket = sessions[project.id];
          const current = project.id === currentProjectID;
          return (
            <div key={project.id}>
              <div
                role="button"
                tabIndex={0}
                title={project.canonical}
                onClick={() => onToggle(project.id)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault();
                    onToggle(project.id);
                  }
                }}
                className={`group relative flex cursor-pointer items-center gap-1.5 rounded-md py-1.5 pr-2 pl-2 select-none hover:bg-(--panel-2) ${
                  current ? 'text-(--accent)' : 'text-(--muted)'
                }`}
              >
                {open ? (
                  <FolderOpenOutlined className="shrink-0 text-[13px] text-(--accent)" />
                ) : (
                  <FolderOutlined className="shrink-0 text-[13px] text-(--muted)" />
                )}
                <MarqueeText text={workspaceName(project)} className="min-w-0 flex-1 text-[13px]" />
                <span
                  className="flex shrink-0 items-center gap-1 opacity-0 group-hover:opacity-100 max-sm:opacity-100"
                  onClick={(event) => event.stopPropagation()}
                  onKeyDown={(event) => event.stopPropagation()}
                >
                  <Dropdown
                    trigger={['click']}
                    menu={{
                      items: [
                        { key: 'rename', label: '重命名', icon: <EditOutlined /> },
                        ...(onRevealWorkspace
                          ? [
                              {
                                key: 'reveal',
                                label: '在文件夹中展示',
                                icon: <FolderOpenOutlined />,
                              },
                            ]
                          : []),
                      ],
                      onClick: ({ key }) => {
                        if (key === 'rename') startRenameWorkspace(project);
                        if (key === 'reveal') onRevealWorkspace?.(project.canonical);
                      },
                    }}
                  >
                    <Button
                      type="text"
                      size="small"
                      title="工作区操作"
                      icon={<EllipsisOutlined />}
                    />
                  </Dropdown>
                  <Button
                    type="text"
                    size="small"
                    title="新建会话"
                    icon={<PlusOutlined />}
                    onClick={() => onNew(project)}
                  />
                </span>
              </div>

              {open && (
                <div className="mt-0.5 space-y-0.5 pl-4">
                  {(bucket?.list ?? []).map((session) => {
                    const active = session.id === currentSessionID;
                    const runState = metas[session.id]?.runState;
                    const phase = runState?.phase;
                    const running = phase === 'running';
                    // 当前会话、悬停、菜单打开时都是选中态。
                    const selected = active || openMenuID === session.id;
                    return (
                      <div key={session.id} className="group relative">
                        <Button
                          type="text"
                          block
                          onClick={() => onSelect(session)}
                          className={`h-auto! rounded-md! py-1.5! pr-2! pl-2! text-left! transition-none! [font:inherit]! ${
                            selected ? 'bg-(--panel-2)!' : 'group-hover:bg-(--panel-2)!'
                          }`}
                        >
                          <span className="flex w-full min-w-0 items-center gap-2">
                            <MarqueeText
                              text={session.title?.trim() || '未命名会话'}
                              className={`min-w-0 flex-1 text-[13px] ${
                                selected ? 'text-(--text)' : 'text-(--muted)'
                              }`}
                            />
                            <span
                              className={`shrink-0 text-[11px] ${
                                openMenuID === session.id
                                  ? 'opacity-0'
                                  : 'opacity-100 group-hover:opacity-0 max-sm:opacity-0'
                              }`}
                            >
                              {runState?.hasForm ? (
                                <span className="text-(--info)">待表单</span>
                              ) : runState?.hasApproval ? (
                                <span className="text-(--warn)">待审批</span>
                              ) : running ? (
                                <span className="flex items-center gap-1 text-(--accent)">
                                  <span className="size-1.5 animate-pulse rounded-full bg-current" />
                                  运行中
                                </span>
                              ) : phase === 'error' ? (
                                <span className="text-(--err)">错误</span>
                              ) : (
                                <span className="text-(--muted)">{timeAgo(session.updatedAt)}</span>
                              )}
                            </span>
                          </span>
                        </Button>
                        <Dropdown
                          trigger={['click']}
                          open={openMenuID === session.id}
                          onOpenChange={(menuOpen) =>
                            setOpenMenuID((id) =>
                              menuOpen ? session.id : id === session.id ? null : id
                            )
                          }
                          menu={{
                            items: [
                              { key: 'rename', label: '重命名', icon: <EditOutlined /> },
                              {
                                key: 'delete',
                                label: '删除',
                                icon: <DeleteOutlined />,
                                danger: true,
                                // 运行中删除会被内核拒绝；重命名仍然可用。
                                disabled: running,
                              },
                            ],
                            onClick: ({ key }) => {
                              if (key === 'rename') startRenameSession(session);
                              if (key === 'delete') confirmDelete(session);
                            },
                          }}
                        >
                          <Button
                            type="text"
                            size="small"
                            title="会话操作"
                            className={`absolute! top-1/2 right-1 -translate-y-1/2 max-sm:opacity-100! ${
                              openMenuID === session.id
                                ? 'opacity-100!'
                                : 'opacity-0! group-hover:opacity-100!'
                            }`}
                            icon={<EllipsisOutlined />}
                          />
                        </Dropdown>
                      </div>
                    );
                  })}
                  {bucket?.loading && !bucket.list.length && (
                    <div className="px-2 py-2 text-center text-xs text-(--muted)">加载中…</div>
                  )}
                  {!bucket?.loading && !bucket?.list.length && (
                    <div className="px-2 py-2 text-center text-xs text-(--muted)">还没有会话</div>
                  )}
                  {bucket?.cursor && (
                    <Button
                      block
                      type="text"
                      size="small"
                      loading={bucket.loading}
                      onClick={() => onLoadMore(project.id)}
                    >
                      加载更多
                    </Button>
                  )}
                </div>
              )}
            </div>
          );
        })}
        {!projects.length && (
          <div className="px-2 py-6 text-center text-xs text-(--muted)">还没有工作区</div>
        )}
      </div>

      <Modal
        title={renaming?.kind === 'workspace' ? '重命名工作区' : '重命名会话'}
        open={!!renaming}
        getContainer={chatScopeContainer}
        centered
        okText="保存"
        cancelText="取消"
        confirmLoading={saving}
        onOk={() => void submitRename()}
        onCancel={() => setRenaming(null)}
        destroyOnHidden
      >
        <Input
          value={title}
          onChange={(event) => setTitle(event.target.value)}
          onPressEnter={() => void submitRename()}
          maxLength={60}
          autoFocus
          placeholder={renaming?.kind === 'workspace' ? '工作区名称' : '会话标题'}
        />
      </Modal>
    </div>
  );
}
