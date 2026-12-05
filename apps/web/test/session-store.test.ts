import { afterEach, describe, expect, it, vi } from 'vitest';
import type { LaneMessage } from '@lane/lane-protocol';
import {
  createSessionStore,
  hasApprovalRequest,
  hasFormRequest,
  runPhaseOf,
} from '@core/lib/sessionStore';
import { useAppStore } from '@core/lib/store';

// 必须在模块导入前准备好 localStorage，zustand persist 只在创建时取一次。
vi.hoisted(() => {
  const storage = new Map<string, string>();
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => void storage.set(key, value),
      removeItem: (key: string) => void storage.delete(key),
    },
  });
});

const conn = { baseUrl: 'http://127.0.0.1:1', token: 't', directory: '' };

afterEach(() => {
  vi.unstubAllGlobals();
});

function fakeClient(page: { data: LaneMessage[]; next: string | null } = { data: [], next: null }) {
  const messages = vi.fn(async () => page);
  const client = {
    session: {
      messages,
      steer: vi.fn(async () => ({ ok: true })),
      interrupt: vi.fn(async () => ({ ok: true })),
    },
  };
  return { client: client as never, messages };
}

describe('createSessionStore', () => {
  it('ensure 复用同一 Chat，setActive/dispose 更新 store', () => {
    const store = createSessionStore(conn, fakeClient().client);
    const meta = store.getState().ensure('s1');
    const chat = store.getState().chatFor('s1');
    expect(store.getState().sessions.s1).toBe(meta);
    expect(store.getState().sessions.s1.runState.phase).toBe('idle');
    expect(store.getState().chatFor('s1')).toBe(chat);

    store.getState().setActive('s1');
    expect(store.getState().activeID).toBe('s1');

    store.getState().dispose('s1');
    expect(store.getState().sessions.s1).toBeUndefined();
    expect(store.getState().activeID).toBeNull();
    expect(store.getState().chatFor('s1')).not.toBe(chat);
  });

  it('一轮正常结束后延时重拉消息，拿回持久化视图', async () => {
    vi.useFakeTimers();
    try {
      const page = {
        data: [{ id: 'a1', role: 'assistant', metadata: { created: 1 }, parts: [] } as LaneMessage],
        next: null,
      };
      const { client, messages } = fakeClient(page);
      const store = createSessionStore(conn, client);
      store.getState().ensure('s1');
      const chat = store.getState().chatFor('s1');

      (chat as any).onFinish?.({ isAbort: false, isError: false, message: {}, messages: [] });
      await vi.advanceTimersByTimeAsync(300);

      expect(messages).toHaveBeenCalledWith('s1', { limit: 100 });
      expect(store.getState().chatFor('s1').messages).toEqual(page.data);
    } finally {
      vi.useRealTimers();
    }
  });

  it('hydrate 只拉一次第一页，不覆盖已有消息', async () => {
    const page = {
      data: [{ id: 'u1', role: 'user', parts: [{ type: 'text', text: 'hi' }] }] as LaneMessage[],
      next: null,
    };
    const { client, messages } = fakeClient(page);
    const store = createSessionStore(conn, client);
    store.getState().ensure('s1');
    await store.getState().hydrate('s1');
    expect(store.getState().chatFor('s1').messages).toHaveLength(1);
    expect(store.getState().sessions.s1.hydrated).toBe(true);

    await store.getState().hydrate('s1');
    expect(messages).toHaveBeenCalledTimes(1);

    store.getState().ensure('s2');
    store.getState().chatFor('s2').messages = page.data;
    await store.getState().hydrate('s2');
    expect(messages).toHaveBeenCalledTimes(1);
    expect(store.getState().chatFor('s2').messages).toHaveLength(1);
  });

  it('runPhaseOf 映射 Chat 状态', () => {
    expect(runPhaseOf('ready')).toBe('idle');
    expect(runPhaseOf('submitted')).toBe('running');
    expect(runPhaseOf('streaming')).toBe('running');
    expect(runPhaseOf('error')).toBe('error');
  });

  it('hasApprovalRequest 识别等待审批的工具调用', () => {
    const messages = (state: string) =>
      [
        {
          id: 'a1',
          role: 'assistant',
          parts: [
            {
              type: 'tool-bash',
              toolCallId: 't1',
              state,
              input: {},
              approval: { id: 'ap1' },
            },
          ],
        },
      ] as unknown as LaneMessage[];

    expect(hasApprovalRequest(messages('approval-requested'))).toBe(true);
    expect(hasApprovalRequest(messages('input-available'))).toBe(false);
    expect(hasApprovalRequest([])).toBe(false);
  });

  it('replyApproval 把允许/拒绝转成单次布尔响应', () => {
    const store = createSessionStore(conn, fakeClient().client);
    store.getState().ensure('approval');
    const chat = store.getState().chatFor('approval');
    const spy = vi.spyOn(chat, 'addToolApprovalResponse');

    store.getState().replyApproval('approval', 'ap1', true);
    store.getState().replyApproval('approval', 'ap1', false);
    expect(spy.mock.calls).toEqual([
      [{ id: 'ap1', approved: true }],
      [{ id: 'ap1', approved: false }],
    ]);
  });

  it('hasFormRequest 识别等待回答的 question 表单', () => {
    const messages = (type: string, state: string) =>
      [
        {
          id: 'a1',
          role: 'assistant',
          parts: [{ type, toolCallId: 'q1', state, input: {} }],
        },
      ] as unknown as LaneMessage[];

    expect(hasFormRequest(messages('tool-question', 'input-available'))).toBe(true);
    expect(hasFormRequest(messages('tool-question', 'output-available'))).toBe(false);
    expect(hasFormRequest(messages('tool-bash', 'input-available'))).toBe(false);
    expect(hasFormRequest([])).toBe(false);
  });

  it('运行结束事件在 running→idle 时触发', async () => {
    const store = createSessionStore(conn, fakeClient().client);
    store.getState().ensure('s1');
    const chat = store.getState().chatFor('s1');
    let status: 'ready' | 'streaming' = 'ready';
    Object.defineProperty(chat, 'status', { configurable: true, get: () => status });
    const ended: string[] = [];
    const off = store.getState().onRunEnd((id) => ended.push(id));

    status = 'streaming';
    await store.getState().steer('s1', '继续');
    expect(store.getState().sessions.s1.runState.phase).toBe('running');

    status = 'ready';
    await store.getState().stop('s1');
    expect(ended).toEqual(['s1']);
    off();
  });

  it('运行中的会话 hydrate 不拉取', async () => {
    const { client, messages } = fakeClient();
    const store = createSessionStore(conn, client);
    store.getState().ensure('s1');
    const chat = store.getState().chatFor('s1');
    Object.defineProperty(chat, 'status', { configurable: true, get: () => 'streaming' });

    await store.getState().hydrate('s1');
    expect(messages).not.toHaveBeenCalled();
  });

  it('切换 active 不影响后台会话的 Chat 和消息', () => {
    const store = createSessionStore(conn, fakeClient().client);
    store.getState().ensure('s1');
    store.getState().ensure('s2');
    const background = store.getState().chatFor('s2');
    const messages = [
      { id: 'a1', role: 'assistant', parts: [{ type: 'text', text: '后台结果' }] },
    ] as LaneMessage[];
    background.messages = messages;

    store.getState().setActive('s1');
    expect(store.getState().chatFor('s2')).toBe(background);
    expect(store.getState().chatFor('s2').messages).toStrictEqual(messages);

    store.getState().setActive('s2');
    expect(store.getState().chatFor('s2').messages).toStrictEqual(messages);
  });

  it('disposeAll 清理所有会话并停止后台 Chat', () => {
    const store = createSessionStore(conn, fakeClient().client);
    store.getState().ensure('s1');
    store.getState().ensure('s2');
    const background = store.getState().chatFor('s2');
    store.getState().setActive('s2');

    store.getState().disposeAll();
    expect(store.getState().sessions).toEqual({});
    expect(store.getState().activeID).toBeNull();
    expect(store.getState().chatFor('s2')).not.toBe(background);
  });

  it('送达检测：steering-message 出现后移除待送达追问', async () => {
    const store = createSessionStore(conn, fakeClient().client);
    store.getState().ensure('s1');
    const chat = store.getState().chatFor('s1');
    Object.defineProperty(chat, 'status', { configurable: true, get: () => 'streaming' });

    await store.getState().steer('s1', '追问');
    const id = store.getState().sessions.s1.pendingSteers[0].id;
    expect(store.getState().sessions.s1.pendingSteers).toHaveLength(1);

    chat.messages = [
      { id: 'a1', role: 'assistant', parts: [{ type: 'steering-message', id }] },
    ] as unknown as LaneMessage[];

    // 消息回调有 250ms 节流。
    await vi.waitFor(() => {
      expect(store.getState().sessions.s1.pendingSteers).toHaveLength(0);
    });
    expect(store.getState().sessions.s1.runState.pendingSteerTexts).toHaveLength(0);
  });

  it('本轮结束仍未送达：合并成一条普通消息补发', async () => {
    const bodies: Array<{ messages: LaneMessage[] }> = [];
    const controllers: ReadableStreamDefaultController<Uint8Array>[] = [];
    const encoder = new TextEncoder();
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        bodies.push(JSON.parse(String(init?.body ?? '{}')));
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            controllers.push(controller);
            controller.enqueue(encoder.encode('data: {"type":"start"}\n\n'));
          },
        });
        return new Response(stream, {
          status: 200,
          headers: { 'content-type': 'text/event-stream' },
        });
      })
    );

    const store = createSessionStore(conn, fakeClient().client);
    store.getState().ensure('s1');
    void store.getState().send('s1', '第一轮');
    await vi.waitFor(() => expect(bodies).toHaveLength(1));
    await vi.waitFor(() => expect(store.getState().chatFor('s1').status).not.toBe('ready'));

    await store.getState().steer('s1', '追问');
    expect(store.getState().sessions.s1.pendingSteers).toHaveLength(1);

    controllers[0].close();
    await vi.waitFor(() => expect(bodies).toHaveLength(2));
    expect(JSON.stringify(bodies[1].messages.at(-1))).toContain('追问');
    controllers[1]?.close();
  });

  it('审批挂起时本轮结束不补发追问', async () => {
    const bodies: Array<{ messages: LaneMessage[] }> = [];
    let controller!: ReadableStreamDefaultController<Uint8Array>;
    const encoder = new TextEncoder();
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        bodies.push(JSON.parse(String(init?.body ?? '{}')));
        const stream = new ReadableStream<Uint8Array>({
          start(c) {
            controller = c;
            c.enqueue(encoder.encode('data: {"type":"start"}\n\n'));
          },
        });
        return new Response(stream, {
          status: 200,
          headers: { 'content-type': 'text/event-stream' },
        });
      })
    );

    const store = createSessionStore(conn, fakeClient().client);
    store.getState().ensure('s1');
    void store.getState().send('s1', '第一轮');
    await vi.waitFor(() => expect(bodies).toHaveLength(1));
    await vi.waitFor(() => expect(store.getState().chatFor('s1').status).not.toBe('ready'));

    await store.getState().steer('s1', '追问');
    controller.enqueue(
      encoder.encode(
        'data: {"type":"tool-input-available","toolCallId":"t1","toolName":"bash","input":{"command":"ls"}}\n\n'
      )
    );
    controller.enqueue(
      encoder.encode(
        'data: {"type":"tool-approval-request","approvalId":"ap1","toolCallId":"t1"}\n\n'
      )
    );
    controller.close();

    await vi.waitFor(() => {
      expect(store.getState().sessions.s1.runState.hasApproval).toBe(true);
    });
    // 审批挂起时不补发，追问继续留在待送达列表。
    expect(bodies).toHaveLength(1);
    expect(store.getState().sessions.s1.pendingSteers).toHaveLength(1);
  });

  it('主动停止：未送达追问返回并清空', async () => {
    const store = createSessionStore(conn, fakeClient().client);
    store.getState().ensure('s1');
    const chat = store.getState().chatFor('s1');
    Object.defineProperty(chat, 'status', { configurable: true, get: () => 'streaming' });

    await store.getState().steer('s1', '追问');
    const leftovers = await store.getState().stop('s1');
    expect(leftovers).toEqual(['追问']);
    expect(store.getState().sessions.s1.pendingSteers).toHaveLength(0);
    expect(store.getState().sessions.s1.runState.pendingSteerTexts).toHaveLength(0);
  });

  it('角色按会话保存', () => {
    const store = createSessionStore(conn, fakeClient().client);
    store.getState().ensure('s1');
    store.getState().ensure('s2');
    store.getState().setAgent('s1', 'build');
    expect(store.getState().sessions.s1.agentID).toBe('build');
    expect(store.getState().sessions.s2.agentID).toBeNull();
  });

  it('模型和权限按会话保存，新条目从全局默认初始化', () => {
    useAppStore.getState().setModel({ providerID: 'p', id: 'm0' });
    useAppStore.getState().setPermissionMode('workspace');
    const store = createSessionStore(conn, fakeClient().client);

    store.getState().ensure('s1');
    expect(store.getState().sessions.s1.model).toEqual({ providerID: 'p', id: 'm0' });
    expect(store.getState().sessions.s1.permissionMode).toBe('workspace');

    store.getState().setModel('s1', { providerID: 'p', id: 'm1' });
    store.getState().setPermissionMode('s1', 'full');
    expect(store.getState().sessions.s1.model).toEqual({ providerID: 'p', id: 'm1' });
    expect(store.getState().sessions.s1.permissionMode).toBe('full');

    useAppStore.getState().setModel({ providerID: 'p', id: 'm2' });
    useAppStore.getState().setPermissionMode('read-only');
    store.getState().ensure('s2');
    expect(store.getState().sessions.s2.model).toEqual({ providerID: 'p', id: 'm2' });
    expect(store.getState().sessions.s2.permissionMode).toBe('read-only');
    // 已打开过的会话保留自己的选择。
    expect(store.getState().sessions.s1.model).toEqual({ providerID: 'p', id: 'm1' });
    expect(store.getState().sessions.s1.permissionMode).toBe('full');
  });

  it('空闲会话超过上限时按 LRU 驱逐', () => {
    const store = createSessionStore(conn, fakeClient().client);
    for (let i = 1; i <= 25; i++) store.getState().ensure(`s${i}`);

    store.getState().setActive('s25');
    const sessions = Object.keys(store.getState().sessions);
    expect(sessions).toHaveLength(21);
    expect(store.getState().sessions.s1).toBeUndefined();
    expect(store.getState().sessions.s4).toBeUndefined();
    expect(store.getState().sessions.s5).toBeDefined();
    expect(store.getState().sessions.s25).toBeDefined();
  });

  it('待审批的会话不驱逐', () => {
    const store = createSessionStore(conn, fakeClient().client);
    store.getState().ensure('approval');
    store.getState().chatFor('approval').messages = [
      {
        id: 'a1',
        role: 'assistant',
        parts: [
          {
            type: 'tool-bash',
            toolCallId: 't1',
            state: 'approval-requested',
            input: {},
            approval: { id: 'ap1' },
          },
        ],
      },
    ] as unknown as LaneMessage[];

    for (let i = 1; i <= 22; i++) store.getState().ensure(`s${i}`);
    store.getState().setActive('s22');

    // 22 个普通条目只有 21 个可驱逐，只挤掉最久未访问的 s1。
    expect(store.getState().sessions.approval).toBeDefined();
    expect(store.getState().sessions.s1).toBeUndefined();
    expect(store.getState().sessions.s2).toBeDefined();
  });

  it('truncateAfter 只作用于紧随的一次请求', async () => {
    const bodies: Array<Record<string, unknown>> = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        bodies.push(JSON.parse(String(init?.body ?? '{}')));
        return new Response('', {
          status: 200,
          headers: { 'content-type': 'text/event-stream' },
        });
      })
    );

    const store = createSessionStore(conn, fakeClient().client);
    store.getState().ensure('s1');
    store.getState().chatFor('s1').messages = [
      { id: 'u1', role: 'user', parts: [{ type: 'text', text: 'hi' }] },
      { id: 'a1', role: 'assistant', parts: [{ type: 'text', text: 'yo' }] },
    ] as LaneMessage[];

    await store.getState().regenerate('s1', 'u1');
    await store.getState().send('s1', '继续');

    expect(bodies[0]?.truncateAfter).toBe('u1');
    expect(bodies[1]?.truncateAfter).toBeUndefined();
    vi.unstubAllGlobals();
  });
});
