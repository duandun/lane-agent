import type { LaneErrorBody, LaneMessage, SessionInfo } from '@lane/lane-protocol';

/** 与 packages/kernel/src/models.ts 的 LaneModelInfo 对应，服务端返回的形状。 */
export type LaneModelInfo = {
  id: string;
  name: string;
  provider: string;
  capabilities: { input: Array<'text' | 'image'> };
  limit: { context: number; output: number };
  cost: { input: number; output: number };
};

export type LaneClient = {
  session: {
    list(): Promise<{ data: SessionInfo[] }>;
    create(input?: { title?: string }): Promise<SessionInfo>;
    get(id: string): Promise<SessionInfo>;
    interrupt(id: string): Promise<{ ok: boolean }>;
    update(id: string, patch: { title: string }): Promise<SessionInfo>;
    messages(id: string): Promise<{ data: LaneMessage[] }>;
  };
  model: { list(): Promise<{ data: LaneModelInfo[] }> };
};

export class LaneClientError extends Error {
  readonly code: LaneErrorBody['code'];
  readonly retryable: boolean;

  constructor(body: LaneErrorBody) {
    super(body.message);
    this.name = 'LaneClientError';
    this.code = body.code;
    this.retryable = body.retryable;
  }
}

/** 非 2xx 统一转 LaneClientError；body 不是协议错误体时退回通用分类。 */
async function errorFrom(res: Response): Promise<LaneClientError> {
  const raw = await res.text();
  try {
    const body = JSON.parse(raw) as LaneErrorBody;
    if (typeof body?.code === 'string' && typeof body?.message === 'string') {
      return new LaneClientError(body);
    }
  } catch {
    // 落到下面的通用分类
  }
  return new LaneClientError({
    code: 'internal',
    message: raw || `请求失败（HTTP ${res.status}）`,
    retryable: res.status >= 500,
  });
}

export function createLaneClient(opts: { baseUrl: string; token: string }): LaneClient {
  const baseUrl = opts.baseUrl.replace(/\/+$/, '');
  const auth = { authorization: `Bearer ${opts.token}` };

  async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
    const res = await fetch(baseUrl + path, {
      method,
      headers: body === undefined ? auth : { ...auth, 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (!res.ok) throw await errorFrom(res);
    return (await res.json()) as T;
  }

  const sessionPath = (id: string) => `/v1/sessions/${encodeURIComponent(id)}`;

  return {
    session: {
      list: () => request('GET', '/v1/sessions'),
      create: (input) => request('POST', '/v1/sessions', input ?? {}),
      get: (id) => request('GET', sessionPath(id)),
      interrupt: (id) => request('POST', `${sessionPath(id)}/interrupt`),
      update: (id, patch) => request('POST', sessionPath(id), patch),
      messages: (id) => request('GET', `${sessionPath(id)}/messages`),
    },
    model: { list: () => request('GET', '/v1/models') },
  };
}
