import type {
  AgentInfo,
  LaneFormAnswer,
  LaneMessage,
  LaneModelInfo,
  ModelRef,
  SessionInfo,
  SkillInfo,
} from '@lane/lane-protocol';
import { createRequest, withQuery } from './http';

export { LaneClientError } from './http';

export type LaneClient = {
  health(): Promise<{ version: string; capabilities: string[] }>;
  session: {
    list(input?: {
      location?: string;
      limit?: number;
      cursor?: string;
      archived?: boolean;
    }): Promise<{ data: SessionInfo[]; next: string | null }>;
    create(input?: { location?: string; title?: string }): Promise<SessionInfo>;
    get(id: string): Promise<SessionInfo>;
    update(id: string, patch: { title: string }): Promise<SessionInfo>;
    delete(id: string): Promise<{ ok: boolean }>;
    messages(
      id: string,
      input?: { limit?: number; cursor?: string }
    ): Promise<{ data: LaneMessage[]; next: string | null }>;
    interrupt(id: string): Promise<{ ok: boolean }>;
  };
  model: { list(input?: { location?: string }): Promise<{ data: LaneModelInfo[] }> };
  agent: { list(input?: { location?: string }): Promise<{ data: AgentInfo[] }> };
  skill: { list(input?: { location?: string }): Promise<{ data: SkillInfo[] }> };
  file: {
    read(input: { location?: string; path: string }): Promise<string>;
    write(input: { location?: string; path: string; content: string }): Promise<void>;
  };
  location: { resolve(path: string): Promise<{ location: string }> };
  generate: {
    text(input: {
      location?: string;
      model?: ModelRef;
      agent?: string;
      prompt: string;
      system?: string;
    }): Promise<{ text: string }>;
  };
  form: { reply(sessionID: string, formID: string, answer: LaneFormAnswer): Promise<void> };
};

export function createLaneClient(opts: { baseUrl: string; token: string }): LaneClient {
  const request = createRequest(opts);

  const sessionPath = (id: string) => `/v1/sessions/${encodeURIComponent(id)}`;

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
    },
    model: {
      list: (input = {}) => request('GET', withQuery('/v1/models', { location: input.location })),
    },
    agent: {
      list: (input = {}) => request('GET', withQuery('/v1/agents', { location: input.location })),
    },
    skill: {
      list: (input = {}) => request('GET', withQuery('/v1/skills', { location: input.location })),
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
    },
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
