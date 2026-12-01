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
import type { Project, SessionInfo, SkillInfo } from '@opencode/client';
import AgentPicker from '@core/components/AgentPicker';
import AttachmentButton from '@core/components/AttachmentButton';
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
import { useAttachments } from '@core/hooks/useAttachments';
import { useChatSession, type ChatStatus, type ModelRef } from '@core/hooks/useChatSession';
import { usePhoneSync } from '@core/hooks/usePhoneSync';
import { useWorkspaces } from '@core/hooks/useWorkspaces';
import { appBridge } from '@core/lib/bridge';
import { makeClient, type Conn } from '@core/lib/client';
import { errorText } from '@core/lib/error';
import {
  configuredModelValues,
  deleteProviderModel,
  loadModelConfig,
} from '@core/lib/opencodeConfig';
import { hasTurnOperation, isSkillLoaded } from '@core/lib/skillDraft';
import { stopLanAgent } from '@core/lib/socket';
import { useAppStore, type CustomModel } from '@core/lib/store';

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
 * 单个 OpenCode 会话的聊天外壳：会话与事件流由 useChatSession 负责，
 * 这里只处理模型选择、输入区和弹窗。
 */
export default function Chat({ conn, onDisconnect }: { conn: Conn; onDisconnect: () => void }) {
  const themeMode = useAppStore((state) => state.themeMode);
  const setThemeMode = useAppStore((state) => state.setThemeMode);
  const companion = useAppStore((state) => state.companion);
  const client = useMemo(() => makeClient(conn), [conn]);
  const {
    sessionID,
    projectID,
    loadingMessages,
    hasOlderMessages,
    loadingOlderMessages,
    loadOlderMessages,
    agentID,
    blocks,
    steps,
    revision,
    status,
    busy,
    activity,
    queue,
    forms,
    formPending,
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
    switchModel,
    switchAgent,
  } = useChatSession(conn, client);

  const connect = useAppStore((state) => state.connect);
  const setPending = useAppStore((state) => state.setPending);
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
    forms[0],
    (answer) => void replyForm(answer),
    () => void cancelForm()
  );

  const [draft, setDraft] = useState('');
  const [historyOpen, setHistoryOpen] = useState(false);
  const [historyCollapsed, setHistoryCollapsed] = useState(false);
  const model = useAppStore((state) => state.model);
  const setModel = useAppStore((state) => state.setModel);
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
  const attachments = useAttachments({
    directory: conn.directory,
    disabled: !sessionID || busy,
  });

  async function submit(text: string) {
    if (text.trim()) {
      historyRef.current = [text, ...historyRef.current.filter((item) => item !== text)].slice(
        0,
        10
      );
    }
    setHistoryIndex(-1);
    const skillTags = selectedSkill ? [{ id: selectedSkill.id, name: selectedSkill.name }] : [];
    let note = '';
    try {
      note = await attachments.commit();
    } catch (cause) {
      console.error('保存附件失败：', cause);
      return;
    }
    setDraft('');
    setSelectedSkill(null);
    attachments.clear();
    await send(text + note, skillTags);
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

  // 每个会话打开时都对齐一次全局模型偏好，避免下拉显示与实际使用的模型不一致。
  const modelSyncedFor = useRef<string | null>(null);

  // 当前目录可用的模型，以及服务端默认模型；selected 是调用时的当前选择。
  async function reloadModels(
    selected: ModelRef | null,
    ready: (options: ModelOption[]) => boolean
  ) {
    const location = conn.directory ? { directory: conn.directory } : undefined;
    const [list, current] = await Promise.all([
      client.model.list({ location, types: ['chat'] }),
      client.model.default({ location }),
    ]);
    const options = list.data.map((item) => ({
      value: `${item.providerID}/${item.id}`,
      label: item.name ?? item.id,
      providerID: item.providerID,
      modelID: item.id,
    }));
    // 保存/编辑自定义模型会触发配置 reload，服务端返回的顺序可能变；保留已有顺序，只追加新模型。
    setModelOptions((current) => {
      const byValue = new Map(options.map((item) => [item.value, item]));
      const kept = current.flatMap((item) => {
        const next = byValue.get(item.value);
        return next ? [next] : [];
      });
      const known = new Set(current.map((item) => item.value));
      return [...kept, ...options.filter((item) => !known.has(item.value))];
    });
    // 列表可能先是空的，或只有内置模型（服务端插件还没激活完）；没等到就保留偏好，下一轮再看。
    if (!ready(options)) return options;

    // 保存的模型如果已不在目录里，清掉偏好并退回服务端默认模型。
    const valid = (ref: ModelRef) =>
      options.some((option) => option.value === `${ref.providerID}/${ref.id}`);
    if (selected && !valid(selected)) {
      selected = null;
      setModel(null);
    }
    if (!selected && current.data) {
      const ref = { providerID: current.data.providerID, id: current.data.id };
      setModel(ref);
    }

    setModelsReady(true);
    return options;
  }

  // 服务端 provider 目录在启动和配置 reload 后会短暂返回空列表或旧列表，轮询到满足条件为止。
  // shortcut: 最多等 30 秒，超时保持当前列表，重开页面才会刷新。
  async function reloadModelsWhenReady(
    selected: ModelRef | null,
    ready: (options: ModelOption[]) => boolean = (options) => options.length > 0,
    alive: () => boolean = () => true
  ) {
    for (let attempt = 0; attempt < 60 && alive(); attempt++) {
      try {
        if (ready(await reloadModels(selected, ready))) return;
      } catch {
        // 模型列表属于可选 UI；拉取失败时仍使用服务端默认模型。
      }
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
  }

  useEffect(() => {
    let alive = true;
    void (async () => {
      // 服务端插件激活前会先返回只有内置模型的列表，等配置里的自定义模型都出现再停。
      let expected: string[] = [];
      try {
        expected = configuredModelValues(await loadModelConfig(client, conn.directory));
      } catch {
        // 配置读不到时退回「列表非空即可」，别让下拉一直等。
      }
      await reloadModelsWhenReady(
        useAppStore.getState().model,
        (options) =>
          options.length > 0 &&
          expected.every((value) => options.some((option) => option.value === value)),
        () => alive
      );
    })();
    return () => {
      alive = false;
    };
  }, [client, conn.directory]);

  // 会话创建 / 切换后补一次模型切换，避免默认模型比会话晚返回。
  useEffect(() => {
    if (!sessionID || !model || !modelsReady || modelSyncedFor.current === sessionID) return;
    modelSyncedFor.current = sessionID;
    void switchModel(model);
  }, [model, modelsReady, sessionID]);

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
      await reloadModelsWhenReady(
        model,
        (options) =>
          !options.some(
            (item) => item.providerID === custom.providerID && item.modelID === custom.modelID
          )
      );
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
    void switchModel(ref);
  }

  // 桌面端才提供 skill 选择；Web 端直接跳过。会话创建前 skill 列表可能为空，所以等 sessionID。
  async function refreshSkills(): Promise<SkillInfo[]> {
    if (!appBridge || !sessionID) return [];
    try {
      const result = await client.skill.list({
        location: conn.directory ? { directory: conn.directory } : undefined,
      });
      setSkills(result.data);
      return result.data;
    } catch {
      // 服务端没有 skill API 时忽略。
      return [];
    }
  }

  // 保存后服务端会热加载，但本地列表要主动刷新；仍未出现时用 location.reload 兜底。
  async function handleSkillSaved(saved: { path: string; name: string }) {
    const list = await refreshSkills();
    if (isSkillLoaded(list, saved.name)) return;
    try {
      await client.location.reload({
        headers: conn.directory ? { 'x-opencode-directory': conn.directory } : undefined,
      });
      const again = await refreshSkills();
      if (!isSkillLoaded(again, saved.name)) {
        message.warning('已保存，但服务端尚未加载，可尝试重启 opencode serve');
      }
    } catch {
      message.warning('已保存，但刷新技能列表失败，可稍后手动刷新');
    }
  }

  useEffect(() => {
    void refreshSkills();
  }, [client, conn.directory, sessionID]);

  // 离开聊天页（断开连接）时关掉只在该会话期间开放的局域网端点。
  useEffect(() => () => void stopLanAgent(), []);

  const meta = STATUS_META[status];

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
    if (session.location.directory !== conn.directory) {
      setPending({ sessionID: session.id });
      connect({ ...conn, directory: session.location.directory });
      return;
    }
    void selectSession(session.id, session);
  }

  function newWorkspaceSession(project: Project) {
    if (busy) return;
    if (project.id !== projectID) {
      setPending({ create: true });
      connect({ ...conn, directory: project.canonical });
      return;
    }
    void newSession();
  }

  async function renameWorkspace(id: string, name: string) {
    try {
      await client.project.update({ projectID: id, name });
      await workspaces.refreshProjects();
    } catch (cause) {
      message.error(errorText(cause));
    }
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
      const info = await client.location.get({ location: { directory } });
      await workspaces.refreshProjects();
      workspaces.focusProject(info.project.id);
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
              directory={conn.directory}
              agentID={agentID}
              modelOptions={modelOptions.map((item) => ({ value: item.value, label: item.label }))}
              onSwitch={(id) => void switchAgent(id)}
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
              pending={formPending}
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
                header={appBridge ? attachments.header : undefined}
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
            await reloadModelsWhenReady(model, (options) =>
              options.some(
                (item) => item.providerID === saved.providerID && item.modelID === saved.modelID
              )
            );
            const ref = { providerID: saved.providerID, id: saved.modelID };
            setModel(ref);
            await switchModel(ref);
          }}
        />

        <SaveSkillModal
          open={saveSkillOpen}
          blocks={blocks}
          client={client}
          model={model}
          onClose={() => setSaveSkillOpen(false)}
          onSaved={(saved) => void handleSkillSaved(saved)}
        />
      </div>
    </div>
  );
}
