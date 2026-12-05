import { afterEach, describe, expect, it, vi } from 'vitest';
import { isDeepSeekBaseURL, makeWebSearchTool } from '../src/tools/websearch';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

function mockFetch(handler: () => Response) {
  return vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => handler());
}

describe('makeWebSearchTool', () => {
  it('没有 key 时走免注册 MCP，并解析 SSE 结果', async () => {
    vi.stubEnv('EXA_API_KEY', '');
    const fetchMock = mockFetch(
      () =>
        new Response(
          'event: message\ndata: {"result":{"content":[{"type":"text","text":"1. Lane\\nhttps://lane.dev"}]}}\n\n',
          { status: 200, headers: { 'content-type': 'text/event-stream' } }
        )
    );
    vi.stubGlobal('fetch', fetchMock);

    const out = await makeWebSearchTool().execute({ query: 'lane agent' });

    expect(out).toEqual({
      query: 'lane agent',
      results: [{ title: 'Lane', url: 'https://lane.dev', snippet: '' }],
    });
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(String(url)).toBe('https://mcp.exa.ai/mcp?tools=web_search_exa');
    expect(JSON.parse(String(init?.body))).toMatchObject({
      method: 'tools/call',
      params: { name: 'web_search_exa', arguments: { query: 'lane agent', numResults: 5 } },
    });
  });

  it('配置 key 时直连官方 API', async () => {
    const fetchMock = mockFetch(() =>
      Response.json({ results: [{ title: 'Lane', url: 'https://lane.dev', text: '正文' }] })
    );
    vi.stubGlobal('fetch', fetchMock);

    const out = await makeWebSearchTool({ apiKey: 'k' }).execute({ query: 'q', numResults: 2 });

    expect(out).toEqual({
      query: 'q',
      results: [{ title: 'Lane', url: 'https://lane.dev', snippet: '正文' }],
    });
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(String(url)).toBe('https://api.exa.ai/search');
    expect(init?.headers).toMatchObject({ 'x-api-key': 'k' });
    expect(JSON.parse(String(init?.body))).toMatchObject({ query: 'q', numResults: 2 });
  });

  it('429 时提示配置 exaApiKey', async () => {
    vi.stubEnv('EXA_API_KEY', '');
    vi.stubGlobal(
      'fetch',
      mockFetch(() => new Response('rate limited', { status: 429 }))
    );

    await expect(makeWebSearchTool().execute({ query: 'q' })).rejects.toThrow(/exaApiKey/);
  });

  it('官方 DeepSeek provider 走独立 Search API', async () => {
    vi.stubEnv('EXA_API_KEY', '');
    const fetchMock = mockFetch(() =>
      Response.json({ results: [{ title: 'Lane', url: 'https://lane.dev', summary: '摘要' }] })
    );
    vi.stubGlobal('fetch', fetchMock);

    const out = await makeWebSearchTool({ deepseekApiKey: 'dk' }).execute({
      query: 'q',
      numResults: 3,
    });

    expect(out).toEqual({
      query: 'q',
      results: [{ title: 'Lane', url: 'https://lane.dev', snippet: '摘要' }],
    });
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(String(url)).toBe('https://api.deepseek.com/v1/tools/search');
    expect(init?.headers).toMatchObject({ Authorization: 'Bearer dk' });
    expect(JSON.parse(String(init?.body))).toMatchObject({ query: 'q', count: 3 });
  });

  it('显式 Exa key 优先于 DeepSeek', async () => {
    const fetchMock = mockFetch(() => Response.json({ results: [] }));
    vi.stubGlobal('fetch', fetchMock);

    const out = await makeWebSearchTool({ apiKey: 'ek', deepseekApiKey: 'dk' }).execute({
      query: 'q',
    });
    expect(out).toEqual({ query: 'q', results: [] });
    expect(String(fetchMock.mock.calls[0]![0])).toBe('https://api.exa.ai/search');
  });

  it('只识别官方 api.deepseek.com', () => {
    expect(isDeepSeekBaseURL('https://api.deepseek.com')).toBe(true);
    expect(isDeepSeekBaseURL('https://api.deepseek.com/v1')).toBe(true);
    expect(isDeepSeekBaseURL('http://10.212.129.94:8090/v1')).toBe(false);
    expect(isDeepSeekBaseURL('not a url')).toBe(false);
  });
});
