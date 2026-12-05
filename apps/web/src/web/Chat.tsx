import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type ComponentRef,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import {
  Alert,
  App as AntdApp,
  Badge,
  Button,
  Drawer,
  Dropdown,
  Flex,
  Segmented,
  Spin,
  Switch,
  Tag,
  Tooltip,
  Typography,
} from 'antd';
import { Sender } from '@ant-design/x';
import {
  DesktopOutlined,
  DownOutlined,
  EditOutlined,
  EyeOutlined,
  FileAddOutlined,
  GlobalOutlined,
  LogoutOutlined,
  MenuFoldOutlined,
  MenuOutlined,
  MenuUnfoldOutlined,
  MoonOutlined,
  SunOutlined,
  UnlockOutlined,
} from '@ant-design/icons';
import type { SessionInfo, SkillInfo } from '@lane/lane-protocol';
import type { PhoneForm } from '@lane/protocol';
import AgentPicker from '@core/components/AgentPicker';
import ModelPicker from '@core/components/ModelPicker';
import AttachmentButton from '@core/components/AttachmentButton';
import BrowserPanel from '@core/components/BrowserPanel';
import Companion, { type CompanionState } from '@core/components/companion';
import Messages from '@core/components/Messages';
import PhoneConnect from '@core/components/PhoneConnect';
import SaveSkillModal from '@core/components/SaveSkillModal';
import SessionList from '@core/components/SessionList';
import SkillPicker from '@core/components/SkillPicker';
import TrajectoryView from '@core/components/TrajectoryView';
import ViewRenderer from '@core/components/ViewRenderer';
import { useAttachments } from '@core/hooks/useAttachments';
import { useLaneSession } from '@core/hooks/useLaneSession';
import { useRunEnded } from '@core/hooks/useSessionChats';
import { usePhoneSync } from '@core/hooks/usePhoneSync';
import { useWorkspaces } from '@core/hooks/useWorkspaces';
import { appBridge } from '@core/lib/bridge';
import {
  browserWidthMax,
  clampBrowserWidth,
  DEFAULT_BROWSER_WIDTH,
  MIN_BROWSER_WIDTH,
} from '@core/lib/browserLayout';
import { CHAT_SCOPE_ID } from '@core/lib/chatScope';
import { makeClient, type Conn } from '@core/lib/client';
import { errorText } from '@core/lib/error';
import { hasTurnOperation, isSkillLoaded } from '@core/lib/skillDraft';
import { stopLanAgent } from '@core/lib/socket';
import { useAppStore, type PermissionMode } from '@core/lib/store';
import type { Workspace } from '@core/lib/workspaces';

type ChatStatus = 'connecting' | 'online' | 'offline';

const PERMISSION_ITEMS = [
  { key: 'read-only' as const, label: '仅可查看', icon: <EyeOutlined /> },
  { key: 'workspace' as const, label: '工作区内修改', icon: <EditOutlined /> },
  { key: 'full' as const, label: '完全权限', icon: <UnlockOutlined /> },
];

const THEME_ITEMS = [
  { key: 'auto', label: '跟随系统', icon: <DesktopOutlined /> },
  { key: 'light', label: '浅色', icon: <SunOutlined /> },
  { key: 'dark', label: '深色', icon: <MoonOutlined /> },
];

const STATUS_META: Record<
  ChatStatus,
  { badge: 'processing' | 'success' | 'error'; label: string }
> = {
  connecting: { badge: 'processing', label: '连接中' },
  online: { badge: 'success', label: '已连接' },
  offline: { badge: 'error', label: '已断开' },
};

/**
 * 单个 Lane 会话的聊天外壳：会话与事件流由 useLaneSession 负责，
 * 这里只处理模型选择、输入区和弹窗。
 */
export default function Chat({ conn, onDisconnect }: { conn: Conn; onDisconnect: () => void }) {
  const themeMode = useAppStore((state) => state.themeMode);
  const setThemeMode = useAppStore((state) => state.setThemeMode);
  const companion = useAppStore((state) => state.companion);
  const companionVisible = useAppStore((state) => state.companionVisible);
  const setCompanionVisible = useAppStore((state) => state.setCompanionVisible);
  const client = useMemo(() => makeClient(conn), [conn]);
  const {
    sessionID,
    workspaceID,
    hasOlderMessages,
    loadingOlderMessages,
    loadOlderMessages,
    agentID,
    blocks,
    steps,
    status,
    busy,
    activity,
    queue,
    forms,
    questionView,
    error,
    clearError,
    send,
    steer,
    pendingSteerTexts,
    selectSession,
    newSession,
    renameSession,
    deleteSession,
    stop,
    reply,
    replyForm,
    cancelForm,
    regenerate,
    model,
    setModel,
    permissionMode,
    setPermissionMode,
    setAgent,
    sessionStore,
  } = useLaneSession({ client, conn, location: conn.directory });
  const projectID = workspaceID;
  const permissionItem =
    PERMISSION_ITEMS.find((item) => item.key === permissionMode) ?? PERMISSION_ITEMS[0];
  const loadingMessages = !sessionID;
  const revision = 0;

  const connect = useAppStore((state) => state.connect);
  const setPending = useAppStore((state) => state.setPending);
  const setWorkspaceLabel = useAppStore((state) => state.setWorkspaceLabel);
  const workspaces = useWorkspaces(client, projectID);

  // 只在事件边界刷新会话列表，点开会话本身不重拉，避免列表顺序被刷新打乱。
  // 任意会话（包括后台）一轮结束：刷新所属工作区，更新标题和时间排序。
  useRunEnded(sessionStore, (_sessionID, location) => {
    const project = location || projectID;
    if (project) void workspaces.refreshProject(project);
  });

  // 新建的会话还不在列表里时补拉一次；切换已有会话不会触发。
  const checkedSession = useRef<string | null>(null);
  useEffect(() => {
    if (!projectID || !sessionID || checkedSession.current === sessionID) return;
    const bucket = workspaces.sessions[projectID];
    if (!bucket) return;
    checkedSession.current = sessionID;
    if (!bucket.list.some((item) => item.id === sessionID)) {
      void workspaces.refreshProject(projectID);
    }
  }, [projectID, sessionID, workspaces.sessions, workspaces.refreshProject]);

  // 刚连上的目录可能刚注册成项目，刷新一次工作区列表，避免当前工作区缺席。
  useEffect(() => {
    void workspaces.refreshProjects();
  }, [projectID, workspaces.refreshProjects]);

  // 配对后把非 activity 的对话内容、忙碌状态和待回答表单同步给手机页面。
  usePhoneSync(
    blocks,
    busy,
    forms[0] as unknown as PhoneForm | undefined,
    (answer) => void replyForm(answer),
    () => void cancelForm()
  );

  const [draft, setDraft] = useState('');
  const [historyOpen, setHistoryOpen] = useState(false);
  const [historyCollapsed, setHistoryCollapsed] = useState(false);
  // 已发送内容的最近 10 条，最新在前；上箭头依次回填。
  const historyRef = useRef<string[]>([]);
  const [historyIndex, setHistoryIndex] = useState(-1);
  const [agentModelOptions, setAgentModelOptions] = useState<{ value: string; label: string }[]>(
    []
  );
  const [saveSkillOpen, setSaveSkillOpen] = useState(false);
  const [view, setView] = useState<'chat' | 'trajectory'>('chat');
  const [browserOpen, setBrowserOpen] = useState(false);
  const [browserWidth, setBrowserWidth] = useState(DEFAULT_BROWSER_WIDTH);
  const [browserResizing, setBrowserResizing] = useState(false);
  const browserOpenRef = useRef(false);
  const browserRef = useRef<HTMLElement | null>(null);
  const browserDrag = useRef<{ startX: number; startWidth: number } | null>(null);
  const { message } = AntdApp.useApp();

  useEffect(() => {
    browserOpenRef.current = browserOpen;
  }, [browserOpen]);

  // 拖拽中途卸载（例如退出会话）时恢复页面光标和选择状态。
  useEffect(
    () => () => {
      document.body.style.userSelect = '';
      document.body.style.cursor = '';
    },
    []
  );

  // 窗口变窄时收一下浏览器面板，给聊天区留出空间。
  useEffect(() => {
    const onResize = () => {
      if (!browserOpenRef.current) return;
      setBrowserWidth((width) => clampBrowserWidth(width, window.innerWidth));
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  const closeBrowser = () => {
    browserOpenRef.current = false;
    setBrowserOpen(false);
  };

  // 浏览器面板直接占用聊天区右侧宽度，窗口大小不变。
  const toggleBrowser = () => {
    if (browserOpen) {
      closeBrowser();
      return;
    }
    const bridge = appBridge?.browser;
    if (!bridge) return;
    void bridge
      .openPanel()
      .then(() => {
        browserOpenRef.current = true;
        setBrowserWidth((width) => clampBrowserWidth(width, window.innerWidth));
        setBrowserOpen(true);
      })
      .catch(() => message.error('打开浏览器失败'));
  };

  const startBrowserResize = (event: ReactPointerEvent<HTMLDivElement>) => {
    const bridge = appBridge?.browser;
    if (!bridge) return;
    const width = browserRef.current?.getBoundingClientRect().width ?? browserWidth;
    browserDrag.current = { startX: event.clientX, startWidth: width };
    event.currentTarget.setPointerCapture(event.pointerId);
    setBrowserResizing(true);
    document.body.style.userSelect = 'none';
    document.body.style.cursor = 'col-resize';
    // 原生视图会抢走拖拽经过它的指针事件，调整期间先隐藏，松手后再显示。
    void bridge.setVisible(false);
  };

  const moveBrowserResize = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = browserDrag.current;
    if (!drag) return;
    setBrowserWidth(
      clampBrowserWidth(drag.startWidth - (event.clientX - drag.startX), window.innerWidth)
    );
  };

  const finishBrowserResize = () => {
    if (!browserDrag.current) return;
    browserDrag.current = null;
    setBrowserResizing(false);
    document.body.style.userSelect = '';
    document.body.style.cursor = '';
    void appBridge?.browser.setVisible(true);
  };

  const endBrowserResize = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!browserDrag.current) return;
    finishBrowserResize();
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  };

  const nudgeBrowserWidth = (delta: number) => {
    setBrowserWidth((width) => clampBrowserWidth(width + delta, window.innerWidth));
  };
  const attachments = useAttachments({
    client,
    location: conn.directory,
    disabled: !sessionID,
  });
  const [skills, setSkills] = useState<SkillInfo[]>([]);
  const [selectedSkill, setSelectedSkill] = useState<SkillInfo | null>(null);
  const canSaveSkill = useMemo(() => hasTurnOperation(blocks), [blocks]);
  const senderRef = useRef<ComponentRef<typeof Sender>>(null);

  // 切换会话时清空草稿、技能和附件，避免把上一会话的输入带到新会话。
  const clearAttachmentsRef = useRef(attachments.clear);
  clearAttachmentsRef.current = attachments.clear;
  const previousSession = useRef<string | null>(null);
  useEffect(() => {
    const previous = previousSession.current;
    previousSession.current = sessionID;
    if (previous && previous !== sessionID) {
      setDraft('');
      setSelectedSkill(null);
      clearAttachmentsRef.current();
    }
  }, [sessionID]);
  async function submit(text: string) {
    const value = text.trim();
    if (!value) return;
    // 附件在发送时统一写入工作区；文件名作为消息首行的文件清单。
    let files: string[] = [];
    try {
      files = await attachments.commit();
    } catch (cause) {
      message.error(cause instanceof Error ? cause.message : '附件上传失败');
      return;
    }
    const fileLine = files.length
      ? `已上传到工作目录：${files.map((name) => `\`${name}\``).join('、')}`
      : '';
    historyRef.current = [value, ...historyRef.current.filter((item) => item !== value)].slice(
      0,
      10
    );
    setHistoryIndex(-1);
    if (busy) {
      // 运行中不新开一轮，把追问注入当前 agent 循环；追问没有 metadata，文件行直接写进正文。
      if (await steer(fileLine ? `${fileLine}\n\n${value}` : value)) {
        setDraft('');
        setSelectedSkill(null);
        attachments.clear();
      }
      return;
    }
    const skillTags = selectedSkill ? [{ id: selectedSkill.id, name: selectedSkill.name }] : [];
    setDraft('');
    setSelectedSkill(null);
    attachments.clear();
    await send(value, skillTags, files);
  }

  // 光标在开头（或正在翻历史）时，上下箭头浏览已发送内容，避免干扰正常的光标移动。
  function handleHistoryKey(event: React.KeyboardEvent) {
    const items = historyRef.current;
    if (!items.length) return;
    const atStart = (event.currentTarget as HTMLTextAreaElement).selectionStart === 0;
    if (event.key === 'ArrowUp' && (historyIndex >= 0 || atStart)) {
      event.preventDefault();
      const next = Math.min(historyIndex + 1, items.length - 1);
      setHistoryIndex(next);
      setDraft(items[next]);
    } else if (event.key === 'ArrowDown' && historyIndex >= 0) {
      event.preventDefault();
      const next = historyIndex - 1;
      setHistoryIndex(next);
      setDraft(next < 0 ? '' : items[next]);
    }
  }

  // skill 列表来自内核；保存后刷新即可。会话创建前列表可能为空，所以等 sessionID。
  async function refreshSkills(): Promise<SkillInfo[]> {
    if (!sessionID) return [];
    try {
      const result = await client.skill.list(conn.directory ? { location: conn.directory } : {});
      setSkills(result.data);
      return result.data;
    } catch {
      // 服务端没有 skill API 时忽略。
      return [];
    }
  }

  // 内核每次请求重新读技能目录，保存后刷新列表即可。
  async function handleSkillSaved(saved: { path: string; name: string }) {
    const list = await refreshSkills();
    if (!isSkillLoaded(list, saved.name)) {
      message.warning('已保存，但技能列表里还没出现，可稍后手动刷新');
    }
  }

  useEffect(() => {
    void refreshSkills();
  }, [client, conn.directory, sessionID]);

  // 离开聊天页（断开连接）时关掉只在该会话期间开放的局域网端点。
  useEffect(() => () => void stopLanAgent(), []);

  const meta = STATUS_META[status as ChatStatus];

  function companionState(): CompanionState {
    if (status === 'offline' || error) return 'error';
    if (status === 'connecting') return 'takeoff';
    if (queue.length > 0) return 'waiting';
    if (activity === 'talking') return 'talking';
    if (activity === 'reading') return 'reading';
    if (activity === 'working') return 'soaring';
    if (activity === 'thinking') return 'thinking';
    return 'idle';
  }

  // 点会话：目录不同就先切连接目录，并让新的聊天实例打开这一条。
  function selectWorkspaceSession(session: SessionInfo) {
    if (session.location !== conn.directory) {
      setPending({ sessionID: session.id });
      connect({ ...conn, directory: session.location });
      return;
    }
    void selectSession(session.id);
  }

  function newWorkspaceSession(project: Workspace) {
    if (project.id !== projectID) {
      setPending({ create: true });
      connect({ ...conn, directory: project.canonical });
      return;
    }
    void newSession();
  }

  async function renameWorkspace(id: string, name: string) {
    setWorkspaceLabel(id, name);
  }

  async function renameWorkspaceSession(id: string, title: string, ownerID: string) {
    await renameSession(id, title);
    void workspaces.refreshProject(ownerID);
  }

  async function deleteWorkspaceSession(id: string, ownerID: string) {
    try {
      await deleteSession(id);
    } catch (cause) {
      message.error(errorText(cause));
      return;
    }
    void workspaces.refreshProject(ownerID);
  }

  // 选一个目录加入工作区：先访问一次让服务端登记成项目，再排到列表第一位。
  async function addWorkspace() {
    if (!appBridge) return;
    const directory = await appBridge.selectDirectory();
    if (!directory) return;
    try {
      const info = await client.location.resolve(directory);
      workspaces.focusProject(info.location);
    } catch (cause) {
      message.error(errorText(cause));
    }
  }

  // 浏览器版没有 Node 能力，不提供「在文件夹中展示」。
  const revealDirectory = appBridge
    ? (directory: string) => void appBridge?.openPath(directory)
    : undefined;

  // closeOnPick：窄屏抽屉里点完就收起，桌面端侧栏保持常驻。
  const history = (closeOnPick: boolean) => (
    <SessionList
      projects={workspaces.projects}
      sessions={workspaces.sessions}
      expanded={workspaces.expanded}
      currentProjectID={projectID}
      currentSessionID={sessionID}
      sessionStore={sessionStore}
      onToggle={workspaces.toggle}
      onLoadMore={workspaces.loadMore}
      onSelect={(session) => {
        if (closeOnPick) setHistoryOpen(false);
        selectWorkspaceSession(session);
      }}
      onNew={(project) => {
        if (closeOnPick) setHistoryOpen(false);
        newWorkspaceSession(project);
      }}
      onRenameSession={renameWorkspaceSession}
      onDeleteSession={deleteWorkspaceSession}
      onRenameWorkspace={renameWorkspace}
      onRevealWorkspace={revealDirectory}
      onAddWorkspace={appBridge ? addWorkspace : undefined}
    />
  );

  return (
    <div className="flex h-dvh min-w-0 bg-(--bg)">
      {!historyCollapsed && (
        <aside className="hidden w-[260px] shrink-0 border-r border-(--line) sm:block">
          {history(false)}
        </aside>
      )}
      <Drawer
        placement="left"
        size={264}
        open={historyOpen}
        onClose={() => setHistoryOpen(false)}
        closable={false}
        styles={{ body: { padding: 0 } }}
      >
        {history(true)}
      </Drawer>

      <div
        id={CHAT_SCOPE_ID}
        className="@container grid min-w-0 flex-1 grid-rows-[auto_1fr_auto] bg-(--bg) [contain:layout]"
      >
        <header className="flex items-center justify-between gap-4 overflow-hidden border-b border-(--line) bg-(--bar) px-5 py-2.5 text-[13px] backdrop-blur-[10px] max-sm:px-3 max-sm:py-2">
          <Flex align="center" gap={10} className="shrink-0">
            <Button
              type="text"
              className="sm:hidden!"
              icon={<MenuOutlined />}
              onClick={() => setHistoryOpen(true)}
            />
            <Button
              type="text"
              className="max-sm:hidden!"
              title={historyCollapsed ? '展开会话历史' : '折叠会话历史'}
              icon={historyCollapsed ? <MenuUnfoldOutlined /> : <MenuFoldOutlined />}
              onClick={() => setHistoryCollapsed((value) => !value)}
            />
            <Badge status={meta.badge} />
            <Typography.Text strong className="whitespace-nowrap">
              Lane
            </Typography.Text>
          </Flex>
          <Flex align="center" justify="flex-end" wrap gap={8} className="min-w-0 flex-1">
            <AgentPicker
              client={client}
              location={conn.directory}
              agentID={agentID}
              modelOptions={agentModelOptions}
              onSwitch={setAgent}
            />
            <Typography.Text type="secondary" className="text-xs! @max-3xl:hidden">
              {meta.label}
            </Typography.Text>
            {sessionID && (
              <Tooltip title="当前会话 ID">
                <Tag variant="filled" color="blue" className="font-mono @max-3xl:hidden">
                  {sessionID.slice(-8)}
                </Tag>
              </Tooltip>
            )}
            <Segmented<'chat' | 'trajectory'>
              size="small"
              value={view}
              onChange={setView}
              options={[
                { label: '对话', value: 'chat' },
                { label: '轨迹', value: 'trajectory' },
              ]}
            />
            <Tooltip title={canSaveSkill ? '把本轮操作存为技能' : '当前轮次还没有可复用的操作'}>
              <span>
                <Button
                  type="text"
                  icon={<FileAddOutlined />}
                  disabled={!canSaveSkill}
                  onClick={() => setSaveSkillOpen(true)}
                />
              </span>
            </Tooltip>

            <PhoneConnect
              onMessage={(message) => {
                setDraft(message);
                // 等输入框回填后，在下一帧走和发送按钮相同的提交逻辑。
                requestAnimationFrame(() => void submit(message));
              }}
            />
            <Tooltip title={companionVisible ? '隐藏智能伙伴' : '显示智能伙伴'}>
              <Switch
                size="small"
                checked={companionVisible}
                onChange={setCompanionVisible}
                aria-label="智能伙伴"
              />
            </Tooltip>
            <Dropdown
              trigger={['click']}
              menu={{
                selectable: true,
                selectedKeys: [themeMode],
                items: THEME_ITEMS,
                onClick: ({ key }) => {
                  if (key === 'auto' || key === 'light' || key === 'dark') setThemeMode(key);
                },
              }}
            >
              <Button
                type="text"
                title="主题"
                icon={
                  themeMode === 'light' ? (
                    <SunOutlined />
                  ) : themeMode === 'dark' ? (
                    <MoonOutlined />
                  ) : (
                    <DesktopOutlined />
                  )
                }
              />
            </Dropdown>
            {!appBridge && (
              <Button type="text" icon={<LogoutOutlined />} onClick={onDisconnect}>
                断开
              </Button>
            )}
            {appBridge && (
              <Tooltip title={browserOpen ? '关闭浏览器' : '打开浏览器'}>
                <Button type="text" icon={<GlobalOutlined />} onClick={toggleBrowser} />
              </Tooltip>
            )}
          </Flex>
        </header>

        <main
          className={`mx-auto flex min-h-0 w-full min-w-0 flex-col px-4 pt-3 max-sm:px-2.5 max-sm:pt-2 ${
            view === 'trajectory' ? 'max-w-none' : 'max-w-[900px]'
          }`}
        >
          {error && (
            <Alert
              className="mb-2.5"
              type="error"
              showIcon
              closable={{ onClose: clearError }}
              title={error}
            />
          )}

          {view === 'trajectory' ? (
            <TrajectoryView
              client={client}
              sessionID={sessionID}
              blocks={blocks}
              steps={steps}
              busy={busy}
              revision={revision}
            />
          ) : loadingMessages ? (
            <div className="flex min-h-0 flex-1 items-center justify-center">
              <Spin />
            </div>
          ) : (
            <Messages
              blocks={blocks}
              busy={busy}
              directory={conn.directory}
              hasOlder={hasOlderMessages}
              loadingOlder={loadingOlderMessages}
              onLoadOlder={() => void loadOlderMessages()}
              onSuggestion={(text) => {
                setHistoryIndex(-1);
                setDraft(text);
              }}
              onRegenerate={regenerate}
            />
          )}
        </main>

        <footer
          className={`composer mx-auto w-full px-4 pb-[calc(14px+env(safe-area-inset-bottom))] pt-2.5 max-sm:px-2.5 max-sm:pb-[calc(10px+env(safe-area-inset-bottom))] max-sm:pt-2 ${
            view === 'trajectory' ? 'max-w-none' : 'max-w-[900px]'
          }`}
        >
          {forms[0] && questionView ? (
            <ViewRenderer
              descriptor={questionView}
              status="running"
              question={{
                form: forms[0],
                count: forms.length,
                pending: false,
                onReply: (answer) => void replyForm(answer),
                onCancel: () => void cancelForm(),
              }}
            />
          ) : (
            <div className={busy ? 'sender-glow' : undefined}>
              {pendingSteerTexts.length > 0 && (
                <div className="mb-1.5 space-y-1 text-xs text-(--muted)" role="status">
                  {pendingSteerTexts.map((text, index) => (
                    <div key={`${index}:${text}`} className="flex items-center gap-1.5">
                      <span className="shrink-0 rounded-full border border-(--accent)/25 bg-(--accent)/10 px-1.5 py-0.5 text-[10px] leading-none text-(--accent)">
                        追问
                      </span>
                      <span
                        className="line-clamp-1 min-w-0 flex-1 wrap-break-word text-sm"
                        title={text}
                      >
                        {text}
                      </span>
                    </div>
                  ))}
                  <div className="text-[11px]">
                    已排队 {pendingSteerTexts.length} 条，将在本轮下一步生效
                  </div>
                </div>
              )}
              <Sender
                ref={senderRef}
                className={busy ? 'thinking' : undefined}
                value={draft}
                onChange={setDraft}
                onKeyDown={handleHistoryKey}
                onSubmit={(text) => void submit(text)}
                loading={busy && !draft.trim()}
                onCancel={() => {
                  void stop().then((leftover) => {
                    if (!leftover.length) return;
                    setDraft((current) =>
                      current ? `${current}\n\n${leftover.join('\n\n')}` : leftover.join('\n\n')
                    );
                  });
                }}
                disabled={!sessionID}
                placeholder={
                  sessionID
                    ? busy
                      ? '输入追问，Enter 注入当前轮，Shift+Enter 换行'
                      : '描述你要 Lane 做的事，Enter 发送，Shift+Enter 换行'
                    : '正在创建会话…'
                }
                autoSize={{ minRows: 2, maxRows: 2 }}
                header={attachments.header}
                skill={
                  selectedSkill
                    ? {
                        title: selectedSkill.name,
                        value: selectedSkill.id,
                        closable: { onClose: () => setSelectedSkill(null) },
                      }
                    : undefined
                }
                footer={
                  <Flex align="center" justify="space-between" gap={8}>
                    <Flex align="center" gap={6}>
                      <AttachmentButton onClick={attachments.open} disabled={!sessionID} />
                      <SkillPicker
                        skills={skills}
                        selected={selectedSkill}
                        onSelect={(skill) => {
                          setSelectedSkill(skill);
                          // 选中后 Sender 会从 textarea 换成 contenteditable，等重渲染完再聚焦。
                          requestAnimationFrame(() => senderRef.current?.focus());
                        }}
                        onRefresh={() => void refreshSkills()}
                      />
                      <Dropdown
                        trigger={['click']}
                        disabled={busy}
                        menu={{
                          selectable: true,
                          selectedKeys: [permissionMode],
                          items: PERMISSION_ITEMS.map((item) => ({
                            key: item.key,
                            icon: item.icon,
                            label: item.label,
                          })),
                          onClick: ({ key }) => setPermissionMode(key as PermissionMode),
                        }}
                      >
                        <Button
                          size="small"
                          type="text"
                          disabled={busy}
                          className="max-w-[150px]!"
                          icon={permissionItem.icon}
                        >
                          {permissionItem.label}
                          <DownOutlined className="text-[10px]!" />
                        </Button>
                      </Dropdown>
                    </Flex>
                    <ModelPicker
                      client={client}
                      location={conn.directory}
                      model={model}
                      setModel={setModel}
                      onOptionsChange={setAgentModelOptions}
                    />
                  </Flex>
                }
              />
            </div>
          )}
          <div className="flex justify-center text-xs pt-2 text-(--muted) opacity-60">
            内容由AI生成，请核实重要信息
          </div>
        </footer>

        <Companion kind={companion} state={companionState()} />

        {queue[0] ? (
          <ViewRenderer
            descriptor={queue[0].view}
            status="running"
            approval={{
              id: queue[0].id,
              sessionID: queue[0].sessionID,
              toolName: queue[0].toolName,
              input: queue[0].input,
              count: queue.length,
              onReply: (decision) => void reply(decision),
              onFullPermission: () => {
                setPermissionMode('full');
                void reply('once');
                message.success('已切换到完全权限，后续工具调用不再询问');
              },
            }}
          />
        ) : null}

        <SaveSkillModal
          open={saveSkillOpen}
          blocks={blocks}
          client={client}
          conn={conn}
          location={conn.directory}
          model={model}
          onClose={() => setSaveSkillOpen(false)}
          onSaved={(saved) => void handleSkillSaved(saved)}
        />
      </div>

      {appBridge && browserOpen && (
        <>
          {/* 负 margin 让分隔条压在聊天列右缘，不额外占宽度，面板开关时聊天宽度不变。 */}
          <div
            role="separator"
            aria-orientation="vertical"
            aria-label="调整浏览器面板宽度"
            aria-valuemin={MIN_BROWSER_WIDTH}
            aria-valuemax={browserWidthMax(window.innerWidth)}
            aria-valuenow={browserWidth}
            tabIndex={0}
            title="拖动调整浏览器面板宽度"
            className="relative z-10 -ml-1.5 hidden w-1.5 shrink-0 touch-none cursor-col-resize bg-(--line) hover:bg-(--accent) focus-visible:bg-(--accent) md:block"
            onPointerDown={startBrowserResize}
            onPointerMove={moveBrowserResize}
            onPointerUp={endBrowserResize}
            onPointerCancel={endBrowserResize}
            onLostPointerCapture={finishBrowserResize}
            onKeyDown={(event) => {
              if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
              event.preventDefault();
              nudgeBrowserWidth(event.key === 'ArrowLeft' ? 20 : -20);
            }}
          />
          <aside
            ref={browserRef}
            style={{ width: browserWidth }}
            className="hidden shrink-0 bg-(--bg) md:flex md:flex-col"
          >
            <BrowserPanel resizing={browserResizing} onClose={closeBrowser} />
          </aside>
        </>
      )}
    </div>
  );
}
