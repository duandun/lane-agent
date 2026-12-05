import { z } from 'zod';
import { webSearchView } from '@lane/lane-protocol';
import type { KernelTool } from './index';

const EXA_MCP_URL = 'https://mcp.exa.ai/mcp';
const EXA_API_URL = 'https://api.exa.ai/search';
const DEEPSEEK_SEARCH_URL = 'https://api.deepseek.com/v1/tools/search';
/** 工具输出上限：搜索摘要够用即可，避免把上下文撑爆。 */
const MAX_OUTPUT = 8_000;
const MAX_SNIPPET = 1_500;

const webSearchSchema = z.object({
  query: z.string().min(1),
  numResults: z.number().int().min(1).max(10).optional(),
});

type ExaResult = { title?: string; url?: string; text?: string };
type DeepSeekResult = { title?: string; url?: string; summary?: string };

/** web_search 的结构化输出；没有结构化来源时退化为原始文本。 */
export type WebSearchSource = { title: string; url: string; snippet: string };
export type WebSearchOutput = { query: string; results: WebSearchSource[]; text?: string };

type McpPayload = {
  result?: { content?: Array<{ type?: string; text?: string }>; isError?: boolean };
  error?: { code?: number; message?: string };
};

/** MCP 端点可能返回 JSON 或 SSE（data: 行）；取最后一个带 result/error 的载荷。 */
function parseRpc(body: string): McpPayload {
  const lines = body.split('\n');
  const candidates = lines.some((line) => line.startsWith('data:'))
    ? lines.filter((line) => line.startsWith('data:')).map((line) => line.slice(5).trim())
    : [body];
  let parsed: McpPayload | undefined;
  for (const raw of candidates) {
    if (!raw) continue;
    try {
      const value = JSON.parse(raw) as McpPayload;
      if (value.result || value.error) parsed = value;
    } catch {
      // SSE 流里可能混入非 JSON 行，跳过。
    }
  }
  if (!parsed) throw new Error('Exa 返回无法解析');
  return parsed;
}

/** 匿名 MCP 返回「序号. 标题 / URL / 摘要」文本；按空行分块解析成来源。 */
function parseSearchText(text: string): WebSearchSource[] {
  const results: WebSearchSource[] = [];
  for (const block of text.split(/\n{2,}/)) {
    const lines = block
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean);
    if (lines.length === 0) continue;
    const title = lines[0].replace(/^\d+\.\s*/, '') || '(无标题)';
    const hasURL = lines.length > 1 && /^https?:\/\//.test(lines[1]);
    results.push({
      title,
      url: hasURL ? lines[1] : '',
      snippet: lines
        .slice(hasURL ? 2 : 1)
        .join('\n')
        .slice(0, MAX_SNIPPET),
    });
  }
  return results;
}

/** 没配 key 时走 Exa 托管 MCP 的匿名额，有限流。 */
async function searchKeyless(
  query: string,
  numResults: number,
  signal: AbortSignal
): Promise<WebSearchOutput> {
  const response = await fetch(`${EXA_MCP_URL}?tools=web_search_exa`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'web_search_exa', arguments: { query, numResults } },
    }),
    signal,
  });
  const body = await response.text();
  if (!response.ok) {
    const hint =
      response.status === 429 ? '（Exa 免费额度已用尽，可在 lane.json 配置 exaApiKey）' : '';
    throw new Error(`Exa 搜索失败：HTTP ${response.status}${hint} ${body.slice(0, 200)}`);
  }
  const rpc = parseRpc(body);
  if (rpc.error) throw new Error(`Exa 搜索失败：${rpc.error.message ?? rpc.error.code}`);
  const text = (rpc.result?.content ?? [])
    .filter((part) => part.type === 'text' && typeof part.text === 'string')
    .map((part) => part.text)
    .join('\n')
    .trim();
  if (rpc.result?.isError) throw new Error(`Exa 搜索失败：${text || '未知错误'}`);
  const clipped = text.slice(0, MAX_OUTPUT);
  const results = parseSearchText(clipped);
  return results.length > 0
    ? { query, results }
    : { query, results: [], ...(clipped ? { text: clipped } : {}) };
}

/** 配了 key 时直连官方 API，按账号额度且参数更完整。 */
async function searchKeyed(
  query: string,
  numResults: number,
  apiKey: string,
  signal: AbortSignal
): Promise<WebSearchOutput> {
  const response = await fetch(EXA_API_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-api-key': apiKey },
    body: JSON.stringify({ query, type: 'auto', numResults, contents: { text: true } }),
    signal,
  });
  const body = await response.text();
  if (!response.ok) {
    throw new Error(`Exa 搜索失败：HTTP ${response.status} ${body.slice(0, 200)}`);
  }
  const data = JSON.parse(body) as { results?: ExaResult[] };
  const results = (data.results ?? []).map((result): WebSearchSource => ({
    title: result.title ?? '(无标题)',
    url: result.url ?? '',
    snippet: result.text?.slice(0, MAX_SNIPPET) ?? '',
  }));
  return { query, results };
}

/** 只有官方 api.deepseek.com 才有独立 Search API；内部网关（如 maas）没有。 */
export function isDeepSeekBaseURL(baseURL: string): boolean {
  try {
    return new URL(baseURL).hostname === 'api.deepseek.com';
  } catch {
    return false;
  }
}

/** 官方 DeepSeek 模型用账号自己的 Search API（$0.75/千次），不再走 Exa。 */
async function searchDeepSeek(
  query: string,
  numResults: number,
  apiKey: string,
  signal: AbortSignal
): Promise<WebSearchOutput> {
  const response = await fetch(DEEPSEEK_SEARCH_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({ query, count: numResults }),
    signal,
  });
  const body = await response.text();
  if (!response.ok) {
    const hint = response.status === 402 ? '（DeepSeek 账户余额不足）' : '';
    throw new Error(`DeepSeek 搜索失败：HTTP ${response.status}${hint} ${body.slice(0, 200)}`);
  }
  const data = JSON.parse(body) as { results?: DeepSeekResult[] };
  const results = (data.results ?? []).map((result): WebSearchSource => ({
    title: result.title ?? '(无标题)',
    url: result.url ?? '',
    snippet: result.summary?.slice(0, MAX_SNIPPET) ?? '',
  }));
  return { query, results };
}

/** 网页搜索：显式 Exa key 优先，其次是官方 DeepSeek，最后退回 Exa 免注册层。 */
export function makeWebSearchTool(
  options: { apiKey?: string; deepseekApiKey?: string } = {}
): KernelTool {
  const apiKey = options.apiKey ?? process.env.EXA_API_KEY;
  return {
    name: 'web_search',
    description:
      'Search the web and return titles, URLs, and page snippets for current information',
    schema: webSearchSchema,
    requiresPermission: false,
    present(input, output) {
      const view = webSearchView('web_search', input, output);
      return view ? [view] : undefined;
    },
    async execute(raw, ctx) {
      const { query, numResults } = webSearchSchema.parse(raw);
      const signal = ctx?.abortSignal
        ? AbortSignal.any([ctx.abortSignal, AbortSignal.timeout(20_000)])
        : AbortSignal.timeout(20_000);
      const count = numResults ?? 5;
      if (apiKey) return searchKeyed(query, count, apiKey, signal);
      if (options.deepseekApiKey)
        return searchDeepSeek(query, count, options.deepseekApiKey, signal);
      return searchKeyless(query, count, signal);
    },
  };
}
