import type {
  AgentTemplatesResponse,
  ConfigResponse,
  FileListResponse,
  FileUploadComplete,
  IdentityResponse,
  InfoResponse,
  SaveSkillResult,
  SeedAgentsResponse,
  SkillListResponse,
} from '@lane/lane-protocol';
import type { LaneClient } from './types';
import { createRequest, toBase64, withQuery } from './http';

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
