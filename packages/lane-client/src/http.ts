import type { LaneErrorBody } from '@lane/lane-protocol';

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

const BASE64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

/** 浏览器/Node 通用 base64 编码，避免依赖 Buffer 或 btoa。 */
export function toBase64(data: Uint8Array): string {
  let out = '';
  for (let i = 0; i < data.length; i += 3) {
    const b0 = data[i] ?? 0;
    const b1 = data[i + 1];
    const b2 = data[i + 2];
    out += BASE64_ALPHABET[b0 >> 2];
    out += BASE64_ALPHABET[((b0 & 3) << 4) | ((b1 ?? 0) >> 4)];
    out += i + 1 < data.length ? BASE64_ALPHABET[(((b1 ?? 0) & 15) << 2) | ((b2 ?? 0) >> 6)] : '=';
    out += i + 2 < data.length ? BASE64_ALPHABET[(b2 ?? 0) & 63] : '=';
  }
  return out;
}

type QueryValue = string | number | boolean | undefined;

export function withQuery(path: string, params: Record<string, QueryValue>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined) search.set(key, String(value));
  }
  const query = search.toString();
  return query ? `${path}?${query}` : path;
}

export function createRequest(opts: { baseUrl: string; token: string }) {
  const baseUrl = opts.baseUrl.replace(/\/+$/, '');
  const auth = { authorization: `Bearer ${opts.token}` };

  return async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
    const res = await fetch(baseUrl + path, {
      method,
      headers: body === undefined ? auth : { ...auth, 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (!res.ok) throw await errorFrom(res);
    return (await res.json()) as T;
  };
}
