import { useMemo, useRef } from 'react';
import { useChat } from '@ai-sdk/react';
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
export function createLaneChatTransport(
  opts: LaneChatOptions
): DefaultChatTransport<UIMessage> {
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

/** useChat 的薄封装：审批响应后自动补发本轮。 */
export function useLaneChat({
  baseUrl,
  token,
  sessionID,
  getRequest,
  onFinish,
}: LaneChatOptions) {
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
