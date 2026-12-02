import { useEffect, useMemo, useRef, useState, type ComponentRef, type ReactNode } from 'react';
import {
  Alert,
  App as AntdApp,
  Badge,
  Button,
  Drawer,
  Dropdown,
  Flex,
  Select,
  Segmented,
  Spin,
  Tag,
  Tooltip,
  Typography,
} from 'antd';
import { Sender } from '@ant-design/x';
import {
  DeleteOutlined,
  DesktopOutlined,
  EditOutlined,
  FileAddOutlined,
  LogoutOutlined,
  MenuFoldOutlined,
  MenuOutlined,
  MenuUnfoldOutlined,
  MoonOutlined,
  PlusOutlined,
  SunOutlined,
} from '@ant-design/icons';
import type { ModelRef, SessionInfo, SkillInfo } from '@lane/lane-protocol';
import type { PhoneForm } from '@lane/protocol';
import AgentPicker from '@core/components/AgentPicker';
import CustomModelModal from '@core/components/CustomModelModal';
import Companion, { type CompanionState } from '@core/components/companion';
import Messages from '@core/components/Messages';
import PermissionModal from '@core/components/PermissionModal';
import PhoneConnect from '@core/components/PhoneConnect';
import QuestionPrompt from '@core/components/QuestionPrompt';
import SaveSkillModal from '@core/components/SaveSkillModal';
import SessionList from '@core/components/SessionList';
import SkillPicker from '@core/components/SkillPicker';
import TrajectoryView from '@core/components/TrajectoryView';
import { useLaneSession } from '@core/hooks/useLaneSession';
import { usePhoneSync } from '@core/hooks/usePhoneSync';
import { useWorkspaces } from '@core/hooks/useWorkspaces';
import { appBridge } from '@core/lib/bridge';
import { makeClient, type Conn } from '@core/lib/client';
import { errorText } from '@core/lib/error';
import { deleteProviderModel } from '@core/lib/laneConfig';
import { hasTurnOperation, isSkillLoaded } from '@core/lib/skillDraft';
import { stopLanAgent } from '@core/lib/socket';
import { useAppStore, type CustomModel } from '@core/lib/store';
import type { Workspace } from '@core/lib/workspaces';

type ChatStatus = 'connecting' | 'online' | 'offline';

type ModelOption = {
  value: string;
  label: string;
  providerID: string;
  modelID: string;
};

const CUSTOM_ADD_VALUE = '__custom_add__';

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
    error,
    clearError,
    send,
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
    setAgent,
  } = useLaneSession({ client, conn, location: conn.directory });
  const projectID = workspaceID;
  const loadingMessages = !sessionID;
  const revision = 0;

  const connect = useAppStore((state) => state.connect);
  const setPending = useAppStore((state) => state.setPending);
  const setWorkspaceLabel = useAppStore((state) => state.setWorkspaceLabel);
  const workspaces = useWorkspaces(client, projectID);

  // 只在事件边界刷新会话列表，点开会话本身不重拉，避免列表顺序被刷新打乱。
  // 一轮跑完：更新标题和时间排序。
  const wasBusy = useRef(false);
  useEffect(() => {
    if (wasBusy.current && !busy && projectID) void workspaces.refreshProject(projectID);
    wasBusy.current = busy;
  }, [busy, projectID, workspaces.refreshProject]);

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
  const [modelOptions, setModelOptions] = useState<ModelOption[]>([]);
  const [modelsReady, setModelsReady] = useState(false);
  const [customOpen, setCustomOpen] = useState(false);
  const [saveSkillOpen, setSaveSkillOpen] = useState(false);
  const [view, setView] = useState<'chat' | 'trajectory'>('chat');
  const [editingModel, setEditingModel] = useState<CustomModel | null>(null);
  const customModels = useAppStore((state) => state.customModels);
  const removeCustomModel = useAppStore((state) => state.removeCustomModel);
  const { message } = AntdApp.useApp();
  const [skills, setSkills] = useState<SkillInfo[]>([]);
  const [selectedSkill, setSelectedSkill] = useState<SkillInfo | null>(null);
  const canSaveSkill = useMemo(() => hasTurnOperation(blocks), [blocks]);
  const senderRef = useRef<ComponentRef<typeof Sender>>(null);
  async function submit(text: string) {
    if (text.trim()) {
      historyRef.current = [text, ...historyRef.current.filter((item) => item !== text)].slice(
        0,
        10
      );
    }
    setHistoryIndex(-1);
    const skillTags = selectedSkill ? [{ id: selectedSkill.id, name: selectedSkill.name }] : [];
    setDraft('');
    setSelectedSkill(null);
    await send(text, skillTags);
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

  // 当前工作区可用的模型；内核每次请求重新读配置，保存后重新拉一次即可。
  async function loadModels() {
    try {
      const page = await client.model.list(
        conn.directory ? { location: conn.directory } : {}
      );
      const options = page.data.map((item) => ({
        value: `${item.provider}/${item.id}`,
        label: item.name ?? item.id,
        providerID: item.provider,
        modelID: item.id,
      }));
      setModelOptions(options);
    } catch {
      // 模型列表属于可选 UI；失败时使用服务端默认模型。
    }
  }

  useEffect(() => {
    void loadModels();
  }, [client, conn.directory]);

  const modelSelectOptions = [
    ...modelOptions,
    {
      value: CUSTOM_ADD_VALUE,
      label: '添加自定义模型',
      providerID: '',
      modelID: '',
      className: 'model-add-option',
    },
  ];

  const currentCustomModel =
    customModels.find(
      (item) => item.providerID === model?.providerID && item.modelID === model?.id
    ) ?? null;

  async function deleteCustomModel(custom: CustomModel) {
    if (currentCustomModel === custom) return;
    try {
      await deleteProviderModel(client, conn.directory, custom.providerID, custom.modelID);
      removeCustomModel(custom);
      message.success('自定义模型已删除');
      // 等删掉的模型从目录里消失，避免 reload 期间拿到旧列表留在下拉里。
      await loadModels();
    } catch (cause) {
      message.error(errorText(cause));
    }
  }

  /** 模型下拉的卡片式布局：状态点、名称、自定义标记、Provider。 */
  function renderModelOption(option: {
    value?: unknown;
    label?: ReactNode;
    data?: ModelOption;
  }): ReactNode {
    if (String(option.value) === CUSTOM_ADD_VALUE) {
      return (
        <span className="flex w-full items-center justify-center gap-1.5 text-[13px] text-(--muted)">
          <PlusOutlined className="text-[11px]" />
          添加自定义模型
        </span>
      );
    }

    // 自定义字段挂在 option.data 上，FlattenOptionData 不会把它们展开到顶层。
    const { providerID = '', modelID = '' } = option.data ?? {};
    const label = option.data?.label ?? option.label;
    const selected = !!model && `${providerID}/${modelID}` === `${model.providerID}/${model.id}`;
    const custom = customModels.find(
      (item) => item.providerID === providerID && item.modelID === modelID
    );

    return (
      <div className="group flex w-full min-w-0 items-center gap-2.5">
        <span
          className={`h-2 w-2 shrink-0 rounded-full ${selected ? 'bg-(--ok)' : 'bg-(--line)'}`}
        />
        <span className="min-w-0 truncate text-[13px] text-(--text)">{label}</span>
        {custom && (
          <span className="shrink-0 rounded-full border border-(--accent)/30 bg-(--accent)/10 px-1.5 py-px text-[11px] leading-4 text-(--accent)">
            自定义
          </span>
        )}
        <span className="ml-auto flex shrink-0 items-center gap-1">
          {/* 自定义模型悬停时用编辑/删除按钮替换 provider ID。 */}
          <span
            className={`font-mono text-[11px] text-(--muted) ${selected ? 'hidden' : ''} ${
              custom ? 'group-hover:hidden' : ''
            }`}
          >
            {providerID}
          </span>
          {custom && (
            <span
              className="hidden items-center group-hover:flex"
              onMouseDown={(event) => event.preventDefault()}
              onClick={(event) => event.stopPropagation()}
            >
              <Button
                size="small"
                type="text"
                title="编辑"
                icon={<EditOutlined />}
                onClick={() => {
                  setEditingModel(custom);
                  setCustomOpen(true);
                }}
              />
              <Button
                size="small"
                type="text"
                danger
                title={selected ? '当前模型不能删除' : '删除'}
                disabled={selected}
                icon={<DeleteOutlined />}
                onClick={() => void deleteCustomModel(custom)}
              />
            </span>
          )}
        </span>
      </div>
    );
  }

  function pickModel(value: string) {
    const slash = value.indexOf('/');
    if (slash < 0) return;
    const ref = { providerID: value.slice(0, slash), id: value.slice(slash + 1) };
    setModel(ref);
  }

  // 桌面端才提供 skill 选择；Web 端直接跳过。会话创建前 skill 列表可能为空，所以等 sessionID。
  async function refreshSkills(): Promise<SkillInfo[]> {
    if (!sessionID) return [];
    try {
      const result = await client.skill.list(
        conn.directory ? { location: conn.directory } : {}
      );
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
    if (busy) return;
    if (session.location !== conn.directory) {
      setPending({ sessionID: session.id });
      connect({ ...conn, directory: session.location });
      return;
    }
    void selectSession(session.id);
  }

  function newWorkspaceSession(project: Workspace) {
    if (busy) return;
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
    await deleteSession(id);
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
      busy={busy}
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

      <div className="grid min-w-0 flex-1 grid-rows-[auto_1fr_auto] bg-(--bg)">
        <header className="flex items-center justify-between gap-4 overflow-hidden border-b border-(--line) bg-(--bar) px-5 py-2.5 text-[13px] backdrop-blur-[10px] max-sm:px-3 max-sm:py-2">
          <Flex align="center" gap={10} className="min-w-0 flex-1 overflow-hidden">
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
          <Flex align="center" gap={8} className="shrink-0">
            <AgentPicker
              client={client}
              location={conn.directory}
              agentID={agentID}
              modelOptions={modelOptions.map((item) => ({ value: item.value, label: item.label }))}
              onSwitch={setAgent}
            />
            <Select
              className="w-[200px]! max-sm:w-[130px]!"
              style={{ maxHeight: 'none' }}
              placeholder="选择模型"
              value={model ? `${model.providerID}/${model.id}` : undefined}
              options={modelSelectOptions}
              optionRender={renderModelOption}
              classNames={{ popup: { root: 'model-picker' } }}
              onChange={(value) => {
                if (value === CUSTOM_ADD_VALUE) {
                  setEditingModel(null);
                  setCustomOpen(true);
                  return;
                }
                pickModel(value);
              }}
              popupMatchSelectWidth={false}
              showSearch={{
                filterOption: (input, option) =>
                  `${option?.label ?? ''} ${option?.providerID ?? ''}`
                    .toLowerCase()
                    .includes(input.toLowerCase()),
              }}
            />
            <Typography.Text type="secondary" className="text-xs!">
              {meta.label}
            </Typography.Text>
            {sessionID && (
              <Tooltip title="当前会话 ID">
                <Tag variant="filled" color="blue" className="font-mono">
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
            <Tooltip
              title={
                !appBridge
                  ? '仅桌面端支持存为技能'
                  : canSaveSkill
                    ? '把本轮操作存为技能'
                    : '当前轮次还没有可复用的操作'
              }
            >
              <span>
                <Button
                  type="text"
                  icon={<FileAddOutlined />}
                  disabled={!appBridge || !canSaveSkill}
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
            <Button type="text" icon={<LogoutOutlined />} onClick={onDisconnect}>
              断开
            </Button>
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
          {forms[0] ? (
            <QuestionPrompt
              form={forms[0]}
              count={forms.length}
              pending={false}
              onReply={(answer) => void replyForm(answer)}
              onCancel={() => void cancelForm()}
            />
          ) : (
            <div className={busy ? 'sender-glow' : undefined}>
              <Sender
                ref={senderRef}
                className={busy ? 'thinking' : undefined}
                value={draft}
                onChange={setDraft}
                onKeyDown={handleHistoryKey}
                onSubmit={(text) => void submit(text)}
                loading={busy}
                onCancel={() => void stop()}
                disabled={!sessionID}
                placeholder={
                  sessionID ? '描述你要 Lane 做的事，Enter 发送，Shift+Enter 换行' : '正在创建会话…'
                }
                autoSize={{ minRows: 2, maxRows: 2 }}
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
                    <Flex align="center" gap={4}>
                      {/*{appBridge && (*/}
                      {/*  <AttachmentButton onClick={attachments.open} disabled={!sessionID || busy} />*/}
                      {/*)}*/}
                      {appBridge && (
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
                      )}
                    </Flex>
                    <Flex align="center" gap={8}>
                      <Typography.Text type="secondary" className="text-xs!">
                        Enter 发送 · Shift+Enter 换行
                      </Typography.Text>
                    </Flex>
                  </Flex>
                }
              />
            </div>
          )}
        </footer>

        <Companion kind={companion} state={companionState()} />

        <PermissionModal
          request={queue[0]}
          count={queue.length}
          onReply={(decision) => void reply(decision)}
        />

        <CustomModelModal
          open={customOpen}
          client={client}
          directory={conn.directory}
          current={model}
          editing={editingModel}
          onClose={() => {
            setCustomOpen(false);
            setEditingModel(null);
          }}
          onSaved={async (saved) => {
            // 等新模型真的出现在目录里再切换，reload 期间列表会短暂为空或还是旧的。
            await loadModels();
            setModel({ providerID: saved.providerID, id: saved.modelID });
          }}
        />

        <SaveSkillModal
          open={saveSkillOpen}
          blocks={blocks}
          client={client}
          location={conn.directory}
          model={model}
          onClose={() => setSaveSkillOpen(false)}
          onSaved={(saved) => void handleSkillSaved(saved)}
        />
      </div>
    </div>
  );
}
