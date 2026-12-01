import type { UIMessage } from 'ai';

/** SSE 每条 data 帧的信封，seq 用于去重与 Last-Event-ID 续传。 */
export type LaneEvent<T = unknown> = {
  id: string;
  seq: number;
  created: number;
  type: string;
  data: T;
};

/** 线上与持久化的统一消息类型，采用 AI SDK 的 UIMessage。 */
export type LaneMessage = UIMessage;
