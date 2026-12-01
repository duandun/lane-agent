import {
  createEventDecoder,
  type LaneErrorBody,
  type LaneEvent,
  type LaneMessage,
  type SessionInfo,
} from '@lane/lane-protocol';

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
  event: { subscribe(signal?: AbortSignal): AsyncIterable<LaneEvent> };
  session: {
    list(): Promise<{ data: SessionInfo[] }>;
    create(input?: { title?: string }): Promise<SessionInfo>;
    get(id: string): Promise<SessionInfo>;
    prompt(id: string, text: string): Promise<{ ok: boolean }>;
    interrupt(id: string): Promise<{ ok: boolean }>;
    update(id: string, patch: { title: string }): Promise<SessionInfo>;
    messages(id: string): Promise<{ data: LaneMessage[] }>;
  };
  model: { list(): Promise<{ data: LaneModelInfo[] }> };
  permission: { reply(id: string, decision: 'allow' | 'deny'): Promise<{ ok: boolean }> };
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
  // 客户端级续传游标：跨多次 subscribe() 保留，重订阅时带回 Last-Event-ID 并按 seq 丢弃回放。
  let lastEventId: string | undefined;
  let lastSeen = Number.NEGATIVE_INFINITY;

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

  async function* subscribe(signal?: AbortSignal): AsyncIterable<LaneEvent> {
    const headers: Record<string, string> = { ...auth, accept: 'text/event-stream' };
    // shortcut: M1 不自动重连，只在调用方重新 subscribe 时续传。
    if (lastEventId !== undefined) headers['Last-Event-ID'] = lastEventId;
    const res = await fetch(`${baseUrl}/v1/events`, { headers, signal });
    if (!res.ok) throw await errorFrom(res);
    if (!res.body) {
      throw new LaneClientError({ code: 'internal', message: '事件流没有正文', retryable: false });
    }

    const reader = res.body.getReader();
    const text = new TextDecoder();
    const decoder = createEventDecoder();
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) return;
        for (const event of decoder.push(text.decode(value, { stream: true }))) {
          // seq 单调递增：重连回放或重复帧按 seq 丢弃。
          if (event.seq <= lastSeen) continue;
          lastSeen = event.seq;
          lastEventId = event.id;
          yield event;
        }
      }
    } finally {
      await reader.cancel().catch(() => {});
    }
  }

  return {
    event: { subscribe },
    session: {
      list: () => request('GET', '/v1/sessions'),
      create: (input) => request('POST', '/v1/sessions', input ?? {}),
      get: (id) => request('GET', sessionPath(id)),
      prompt: (id, text) => request('POST', `${sessionPath(id)}/prompt`, { text }),
      interrupt: (id) => request('POST', `${sessionPath(id)}/interrupt`),
      update: (id, patch) => request('POST', sessionPath(id), patch),
      messages: (id) => request('GET', `${sessionPath(id)}/messages`),
    },
    model: { list: () => request('GET', '/v1/models') },
    permission: {
      reply: (id, decision) =>
        request('POST', `/v1/permissions/${encodeURIComponent(id)}`, { decision }),
    },
  };
}
