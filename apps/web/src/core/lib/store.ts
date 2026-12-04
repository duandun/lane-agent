import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';
import { appBridge } from './bridge';
import type { Conn } from './client';

export type ThemeMode = 'auto' | 'light' | 'dark';
export type CompanionKind = 'eagle' | 'cat';
export type SavedModel = { providerID: string; id: string };
export type PermissionMode = 'read-only' | 'workspace' | 'full';
export type CustomModel = {
  providerID: string;
  modelID: string;
  name: string;
  baseURL: string;
  apiKey: string;
  /** 是否声明支持图片输入；纯文本模型保持关闭，避免历史截图撑大请求体。 */
  vision?: boolean;
};
export type CustomAgent = { id: string; description: string; system: string; model: string };
/** 切换工作区时要打开的目标：指定会话，或直接新建一个。 */
export type PendingOpen = { sessionID?: string; create?: boolean };

const STORE_KEY = 'lane.store';

type AppState = {
  /** 当前连接；桌面端从主进程拿到地址和 token 后只在内存里保留。 */
  conn: Conn | null;
  /** 上次连接的项目目录；桌面端不持久化凭据，启动时只靠它恢复工作目录。 */
  directory: string;
  /** 界面主题：跟随系统 / 亮 / 暗。 */
  themeMode: ThemeMode;
  /** 左下角的智能伙伴形象。 */
  companion: CompanionKind;
  /** 智能伙伴是否显示；关闭后保留一个小按钮随时打开。 */
  companionVisible: boolean;
  /** 选中的模型偏好；不在当前目录模型列表里时会被清掉。 */
  model: SavedModel | null;
  /** 本轮权限模式：只读审批 / 工作区内修改 / 完全权限。 */
  permissionMode: PermissionMode;
  /** 通过界面添加的自定义模型，用于显示「自定义」标记和编辑 / 删除按钮。 */
  customModels: CustomModel[];
  /** 自定义角色的前端记录；真正的角色配置在项目 .lane/lane.json 里。 */
  customAgents: CustomAgent[];
  /** 已经把内置默认角色写入 .lane/lane.json 的项目目录，避免每次连接重复播种。 */
  seededAgentDirs: string[];
  /** 跨工作区切换的目标，useLaneSession 启动新目录的聊天时消费并清空，不持久化。 */
  pending: PendingOpen | null;
  /** 用户添加过的工作区（canonical directory）。 */
  knownWorkspaces: string[];
  /** 工作区显示名覆盖，id 是 canonical directory。 */
  workspaceLabels: Record<string, string>;
};

type AppActions = {
  connect: (conn: Conn) => void;
  disconnect: () => void;
  setThemeMode: (mode: ThemeMode) => void;
  setCompanion: (kind: CompanionKind) => void;
  setCompanionVisible: (visible: boolean) => void;
  setModel: (model: SavedModel | null) => void;
  setPermissionMode: (mode: PermissionMode) => void;
  saveCustomModel: (model: CustomModel, previous?: CustomModel) => void;
  removeCustomModel: (model: CustomModel) => void;
  saveCustomAgent: (agent: CustomAgent, previousID?: string) => void;
  removeCustomAgent: (id: string) => void;
  markAgentSeeded: (directory: string) => void;
  setPending: (pending: PendingOpen | null) => void;
  addWorkspace: (location: string) => void;
  setWorkspaceLabel: (location: string, name: string) => void;
};

/** 全局状态：连接、主题、智能伙伴、模型偏好和自定义模型，统一持久化。 */
export const useAppStore = create<AppState & AppActions>()(
  persist(
    (set) => ({
      conn: null,
      directory: '',
      themeMode: 'auto',
      companion: 'eagle',
      companionVisible: false,
      model: null,
      permissionMode: 'read-only',
      customModels: [],
      customAgents: [],
      seededAgentDirs: [],
      pending: null,
      knownWorkspaces: [],
      workspaceLabels: {},
      connect: (conn) => set((state) => ({ conn, directory: conn.directory || state.directory })),
      disconnect: () => set({ conn: null }),
      setThemeMode: (themeMode) => set({ themeMode }),
      setCompanion: (companion) => set({ companion }),
      setCompanionVisible: (companionVisible) => set({ companionVisible }),
      setModel: (model) => set({ model }),
      setPermissionMode: (permissionMode) => set({ permissionMode }),
      // 一个 Provider 下可以有任意多个模型；编辑时把旧条目一并替换掉。
      saveCustomModel: (model, previous) =>
        set((state) => ({
          customModels: [
            ...state.customModels.filter(
              (item) =>
                !(item.providerID === model.providerID && item.modelID === model.modelID) &&
                !(
                  previous &&
                  item.providerID === previous.providerID &&
                  item.modelID === previous.modelID
                )
            ),
            model,
          ],
        })),
      removeCustomModel: (model) =>
        set((state) => ({
          customModels: state.customModels.filter(
            (item) => !(item.providerID === model.providerID && item.modelID === model.modelID)
          ),
        })),
      saveCustomAgent: (agent, previousID) =>
        set((state) => ({
          customAgents: [
            ...state.customAgents.filter((item) => item.id !== agent.id && item.id !== previousID),
            agent,
          ],
        })),
      removeCustomAgent: (id) =>
        set((state) => ({
          customAgents: state.customAgents.filter((item) => item.id !== id),
        })),
      markAgentSeeded: (directory) =>
        set((state) => ({
          seededAgentDirs: state.seededAgentDirs.includes(directory)
            ? state.seededAgentDirs
            : [...state.seededAgentDirs, directory],
        })),
      setPending: (pending) => set({ pending }),
      addWorkspace: (location) =>
        set((state) => ({
          knownWorkspaces: state.knownWorkspaces.includes(location)
            ? state.knownWorkspaces
            : [...state.knownWorkspaces, location],
        })),
      setWorkspaceLabel: (location, name) =>
        set((state) => ({ workspaceLabels: { ...state.workspaceLabels, [location]: name } })),
    }),
    {
      name: STORE_KEY,
      storage: createJSONStorage(() => localStorage),
      // 只持久化数据，不写入 action。
      partialize: ({
        conn,
        directory,
        themeMode,
        companion,
        companionVisible,
        model,
        permissionMode,
        customModels,
        customAgents,
        seededAgentDirs,
        knownWorkspaces,
        workspaceLabels,
      }) => ({
        // 桌面端的内嵌服务每次启动都换端口和密码，凭据不落盘；地址由主进程启动时下发。
        conn: appBridge ? null : conn,
        directory,
        themeMode,
        companion,
        companionVisible,
        model,
        permissionMode,
        customModels,
        customAgents,
        seededAgentDirs,
        knownWorkspaces,
        workspaceLabels,
      }),
    }
  )
);
