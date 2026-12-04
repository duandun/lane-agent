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
import { createRequest, toBase64, withQuery } from './http';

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

export { LaneClientError } from './http';

/** 内核 /v1 HTTP 客户端；`location` 缺省时由内核使用默认工作区。 */
/** 用内核地址和 token 创建客户端；token 以 Bearer 发送。 */
export function createLaneClient(opts: { baseUrl: string; token: string }): LaneClient {
  const request = createRequest(opts);

  const sessionPath = (id: string) => `/v1/sessions/${encodeURIComponent(id)}`;
  const modelPath = (providerID: string, modelID: string) =>
    `/v1/config/models/${encodeURIComponent(providerID)}/${encodeURIComponent(modelID)}`;

  return {
    health: () => request('GET', '/v1/health'),
    session: {
      list: (input = {}) =>
        request(
          'GET',
          withQuery('/v1/sessions', {
            location: input.location,
            limit: input.limit,
            cursor: input.cursor,
            archived: input.archived,
          })
        ),
      create: (input = {}) => request('POST', '/v1/sessions', input),
      get: (id) => request('GET', sessionPath(id)),
      update: (id, patch) => request('POST', sessionPath(id), patch),
      delete: (id) => request('DELETE', sessionPath(id)),
      messages: (id, input = {}) =>
        request(
          'GET',
          withQuery(`${sessionPath(id)}/messages`, { limit: input.limit, cursor: input.cursor })
        ),
      interrupt: (id) => request('POST', `${sessionPath(id)}/interrupt`),
      steer: (id, input) => request('POST', `${sessionPath(id)}/steer`, input),
    },
    model: {
      list: (input = {}) => request('GET', withQuery('/v1/models', { location: input.location })),
    },
    agent: {
      list: (input = {}) => request('GET', withQuery('/v1/agents', { location: input.location })),
    },
    skill: {
      list: (input = {}) =>
        request<SkillListResponse>('GET', withQuery('/v1/skills', { location: input.location })),
      save: (input) => request<SaveSkillResult>('POST', '/v1/skills', input),
    },
    file: {
      read: async (input) => {
        const data = await request<{ content: string }>(
          'GET',
          withQuery('/v1/files', { location: input.location, path: input.path })
        );
        return data.content;
      },
      write: async (input) => {
        await request(
          'POST',
          withQuery('/v1/files', { location: input.location, path: input.path }),
          {
            content: input.content,
          }
        );
      },
      list: (input = {}) =>
        request<FileListResponse>(
          'GET',
          withQuery('/v1/files/list', { location: input.location, dir: input.dir })
        ),
      writeBytes: (input) =>
        request<void>(
          'POST',
          withQuery('/v1/files/bytes', { location: input.location, path: input.path }),
          { data: toBase64(input.data) }
        ),
      upload: async (input) => {
        const uploadPath = (id: string) => `/v1/files/uploads/${encodeURIComponent(id)}`;
        const started = await request<{ uploadId: string }>(
          'POST',
          withQuery('/v1/files/uploads', { location: input.location }),
          { path: input.path }
        );
        try {
          const chunkBytes = 4 * 1024 * 1024;
          let index = 0;
          for (let offset = 0; offset < input.data.length; offset += chunkBytes, index++) {
            await request<void>('POST', `${uploadPath(started.uploadId)}/chunks`, {
              index,
              data: toBase64(input.data.subarray(offset, offset + chunkBytes)),
            });
          }
          return await request<FileUploadComplete>(
            'POST',
            `${uploadPath(started.uploadId)}/complete`
          );
        } catch (error) {
          await request<void>('DELETE', uploadPath(started.uploadId)).catch(() => {});
          throw error;
        }
      },
    },
    config: {
      read: (input = {}) =>
        request<ConfigResponse>(
          'GET',
          withQuery('/v1/config', { location: input.location, layer: input.layer })
        ),
      putModel: ({ providerID, modelID, ...body }) =>
        request<void>('PUT', modelPath(providerID, modelID), body),
      patchModel: ({ providerID, modelID, ...body }) =>
        request<void>('PATCH', modelPath(providerID, modelID), body),
      deleteModel: ({ providerID, modelID }) =>
        request<void>('DELETE', modelPath(providerID, modelID)),
      agentTemplates: () => request<AgentTemplatesResponse>('GET', '/v1/agents/templates'),
      putAgent: ({ location, id, ...body }) =>
        request<void>(
          'PUT',
          withQuery(`/v1/config/agents/${encodeURIComponent(id)}`, { location }),
          body
        ),
      deleteAgent: ({ location, id }) =>
        request<void>(
          'DELETE',
          withQuery(`/v1/config/agents/${encodeURIComponent(id)}`, { location })
        ),
      seedAgents: (input = {}) =>
        request<SeedAgentsResponse>(
          'POST',
          withQuery('/v1/config/agents/seed', { location: input.location })
        ),
      ensureIdentity: () => request<IdentityResponse>('POST', '/v1/config/identity'),
    },
    info: () => request<InfoResponse>('GET', '/v1/info'),
    location: {
      resolve: (path) => request('GET', withQuery('/v1/locations/resolve', { path })),
    },
    generate: {
      text: (input) =>
        request(
          'POST',
          withQuery('/v1/generate', { location: input.location }),
          Object.fromEntries(
            Object.entries({
              model: input.model,
              agent: input.agent,
              prompt: input.prompt,
              system: input.system,
            }).filter(([, value]) => value !== undefined)
          )
        ),
    },
    form: {
      reply: async (sessionID, formID, answer) => {
        await request(
          'POST',
          `${sessionPath(sessionID)}/forms/${encodeURIComponent(formID)}/reply`,
          answer
        );
      },
    },
  };
}
