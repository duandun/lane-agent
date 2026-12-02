import { useMemo, useRef } from 'react';
import { useChat, useCompletion } from '@ai-sdk/react';
import {
  DefaultChatTransport,
  lastAssistantMessageIsCompleteWithApprovalResponses,
  type UIMessage,
} from 'ai';
import type { ModelRef } from '@lane/lane-protocol';

export type LaneChatRequest = {
  model?: ModelRef;
  agent?: string;
  skills?: string[];
  truncateAfter?: string;
  permissionMode?: 'read-only' | 'workspace' | 'full';
};

export type LaneChatOptions = {
  baseUrl: string;
  token: string;
  sessionID: string;
  getRequest?: () => LaneChatRequest;
  onFinish?: (options: {
    message: UIMessage;
    messages: UIMessage[];
    isAbort: boolean;
    isDisconnect: boolean;
    isError: boolean;
  }) => void;
};

/** 内核 /v1/chat 使用 UI message stream；用 prepareSendMessagesRequest 附加每轮选择。 */
export function createLaneChatTransport(opts: LaneChatOptions): DefaultChatTransport<UIMessage> {
  const api = `${opts.baseUrl.replace(/\/+$/, '')}/v1/chat`;
  const headers = { Authorization: `Bearer ${opts.token}` };
  return new DefaultChatTransport<UIMessage>({
    api,
    headers,
    prepareSendMessagesRequest: ({ messages }) => ({
      api,
      headers,
      body: {
        sessionID: opts.sessionID,
        messages,
        ...(opts.getRequest?.() ?? {}),
      },
    }),
  });
}

export type LaneCompletionRequest = { model?: ModelRef; skill?: string };

export type LaneCompletionOptions = {
  baseUrl?: string;
  token?: string;
  location?: string;
  getRequest?: () => LaneCompletionRequest;
  onFinish?: (prompt: string, completion: string) => void;
  onError?: (error: Error) => void;
};

/** useCompletion 的薄封装：统一 /v1/generate 流式地址、鉴权、请求体和回调。 */
export function useLaneCompletion({
  baseUrl,
  token,
  location,
  getRequest,
  onFinish,
  onError,
}: LaneCompletionOptions) {
  return useCompletion({
    api: baseUrl
      ? `${baseUrl.replace(/\/+$/, '')}/v1/generate${
          location ? `?location=${encodeURIComponent(location)}` : ''
        }`
      : '',
    headers: token ? { authorization: `Bearer ${token}` } : {},
    body: { stream: true, ...(getRequest?.() ?? {}) },
    throttle: 80,
    onFinish,
    onError,
  });
}

/** useChat 的薄封装：审批响应后自动补发本轮。 */
export function useLaneChat({ baseUrl, token, sessionID, getRequest, onFinish }: LaneChatOptions) {
  const request = useRef(getRequest);
  request.current = getRequest;
  const transport = useMemo(
    () =>
      createLaneChatTransport({
        baseUrl,
        token,
        sessionID,
        getRequest: () => request.current?.() ?? {},
      }),
    [baseUrl, token, sessionID]
  );
  return useChat({
    transport,
    onFinish,
    sendAutomaticallyWhen: lastAssistantMessageIsCompleteWithApprovalResponses,
  });
}
