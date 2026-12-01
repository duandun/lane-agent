import { useMemo } from 'react';
import { useChat } from '@ai-sdk/react';
import {
  DefaultChatTransport,
  lastAssistantMessageIsCompleteWithApprovalResponses,
  type UIMessage,
} from 'ai';

export type LaneChatOptions = {
  baseUrl: string;
  token: string;
  sessionID: string;
};

/** 内核 /v1/chat 使用 UI message stream，直接用 AI SDK 默认 transport。 */
export function createLaneChatTransport(opts: LaneChatOptions): DefaultChatTransport<UIMessage> {
  return new DefaultChatTransport<UIMessage>({
    // 与 makeClient 一致，去掉末尾斜杠再拼路径。
    api: `${opts.baseUrl.replace(/\/+$/, '')}/v1/chat`,
    headers: { Authorization: `Bearer ${opts.token}` },
    body: { sessionID: opts.sessionID },
  });
}

/** useChat 的薄封装：连接参数变化时重建 transport，审批响应后自动补发本轮。 */
export function useLaneChat({ baseUrl, token, sessionID }: LaneChatOptions) {
  const transport = useMemo(
    () => createLaneChatTransport({ baseUrl, token, sessionID }),
    [baseUrl, token, sessionID]
  );
  const chat = useChat({
    transport,
    sendAutomaticallyWhen: lastAssistantMessageIsCompleteWithApprovalResponses,
  });
  return chat;
}
