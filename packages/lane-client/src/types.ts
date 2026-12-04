import type {
  AgentInfo,
  AgentTemplatesResponse,
  AgentWrite,
  ConfigResponse,
  FileListResponse,
  FileUploadComplete,
  IdentityResponse,
  InfoResponse,
  LaneFormAnswer,
  LaneMessage,
  LaneModelInfo,
  ModelPatch,
  ModelRef,
  ModelWrite,
  SaveSkillRequest,
  SaveSkillResult,
  SeedAgentsResponse,
  SessionInfo,
  SkillListResponse,
  SteerRequest,
} from '@lane/lane-protocol';

export type LaneClient = {
  /** 健康检查：内核版本和支持的能力列表。 */
  health(): Promise<{ version: string; capabilities: string[] }>;
  /** 会话：列表、创建、打开、重命名、删除、消息分页、中断和追问。 */
  session: {
    /** 按工作区列出会话；cursor 用于加载下一页，archived 控制是否包含归档。 */
    list(input?: {
      location?: string;
      limit?: number;
      cursor?: string;
      archived?: boolean;
    }): Promise<{ data: SessionInfo[]; next: string | null }>;
    /** 在工作区新建会话；title 缺省为「新会话」。 */
    create(input?: { location?: string; title?: string }): Promise<SessionInfo>;
    /** 读取一条会话。 */
    get(id: string): Promise<SessionInfo>;
    /** 修改会话标题。 */
    update(id: string, patch: { title: string }): Promise<SessionInfo>;
    /** 删除会话；运行中的会话内核会返回 409。 */
    delete(id: string): Promise<{ ok: boolean }>;
    /** 按 cursor 分页读取消息，返回从新到旧的一页。 */
    messages(
      id: string,
      input?: { limit?: number; cursor?: string }
    ): Promise<{ data: LaneMessage[]; next: string | null }>;
    /** 中断当前轮运行。 */
    interrupt(id: string): Promise<{ ok: boolean }>;
    /** 向运行中的会话追问，文本会在下一个 step 边界注入。 */
    steer(id: string, input: SteerRequest): Promise<{ ok: boolean }>;
  };
  /** 列出当前生效的模型（全局与项目配置合并后）。 */
  model: { list(input?: { location?: string }): Promise<{ data: LaneModelInfo[] }> };
  /** 列出可用角色（已过滤 subagent / hidden）。 */
  agent: { list(input?: { location?: string }): Promise<{ data: AgentInfo[] }> };
  skill: {
    /** 列出 ~/.agents/skills 下的技能。 */
    list(input?: { location?: string }): Promise<SkillListResponse>;
    /** 保存或覆盖一个技能。 */
    save(input: SaveSkillRequest): Promise<SaveSkillResult>;
  };
  file: {
    /** 读取文本文件；PDF / Word / Excel 由内核抽取正文。 */
    read(input: { location?: string; path: string }): Promise<string>;
    /** 覆盖写入文本文件。 */
    write(input: { location?: string; path: string; content: string }): Promise<void>;
    /** 列出目录下的文件。 */
    list(input?: { location?: string; dir?: string }): Promise<FileListResponse>;
    /** 单请求写入二进制（base64）；大文件用 upload 分片。 */
    writeBytes(input: { location?: string; path: string; data: Uint8Array }): Promise<void>;
    /** 分片写入工作区：每片 4MB，避免单次请求体过大。 */
    upload(input: {
      location?: string;
      path: string;
      data: Uint8Array;
    }): Promise<FileUploadComplete>;
  };
  config: {
    /** 读取全局或项目配置。 */
    read(input?: { location?: string; layer?: 'global' | 'project' }): Promise<ConfigResponse>;
    /** 新增或替换一个自定义模型。 */
    putModel(input: { providerID: string; modelID: string } & ModelWrite): Promise<void>;
    /** 局部更新模型配置（例如推理强度）。 */
    patchModel(input: { providerID: string; modelID: string } & ModelPatch): Promise<void>;
    /** 删除自定义模型。 */
    deleteModel(input: { providerID: string; modelID: string }): Promise<void>;
    /** 列出内置角色模板。 */
    agentTemplates(): Promise<AgentTemplatesResponse>;
    /** 写入项目角色配置。 */
    putAgent(input: { location?: string; id: string } & AgentWrite): Promise<void>;
    /** 删除项目角色配置。 */
    deleteAgent(input: { location?: string; id: string }): Promise<void>;
    /** 把内置默认角色播种到项目的 .lane/lane.json。 */
    seedAgents(input?: { location?: string }): Promise<SeedAgentsResponse>;
    /** 确保身份指令文件存在，并加入全局 instructions。 */
    ensureIdentity(): Promise<IdentityResponse>;
  };
  /** 内核信息：工作目录、平台和架构。 */
  info(): Promise<InfoResponse>;
  /** 把路径归一化成工作区 location（realpath）。 */
  location: { resolve(path: string): Promise<{ location: string }> };
  generate: {
    /** 非流式生成文本；可覆盖模型、角色和系统提示。 */
    text(input: {
      location?: string;
      model?: ModelRef;
      agent?: string;
      prompt: string;
      system?: string;
    }): Promise<{ text: string }>;
  };
  /** 回答或取消一个挂起的 question 表单。 */
  form: { reply(sessionID: string, formID: string, answer: LaneFormAnswer): Promise<void> };
};