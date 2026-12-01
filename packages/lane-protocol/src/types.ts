import type { UIMessage } from 'ai';
import type { LaneErrorBody } from './schemas';

/** SSE 每条 data 帧的信封，seq 用于去重与 Last-Event-ID 续传。 */
export type LaneEvent<T = unknown> = {
  id: string;
  seq: number;
  created: number;
  type: string;
  data: T;
};

/** 消息片段共用的时间信息。 */
export type PartTime = { created: number; ended?: number };

export type LaneTextPart = {
  type: 'text';
  id: string;
  text: string;
  time: PartTime;
};

export type LaneReasoningPart = {
  type: 'reasoning';
  id: string;
  text: string;
  time: PartTime;
};

export type LaneToolPart = {
  type: 'tool';
  id: string;
  toolName: string;
  input: unknown;
  state: 'running' | 'succeeded' | 'failed';
  output?: unknown;
  error?: string;
  time: PartTime;
};

export type LanePart = LaneTextPart | LaneReasoningPart | LaneToolPart;

// 过渡类型：内核 server 仍在用旧形状折叠事件，任务 2 改存 UIMessage 后删除。
export type LaneUserMessage = {
  id: string;
  sessionID: string;
  type: 'user';
  text: string;
  time: { created: number };
};

export type LaneAssistantMessage = {
  id: string;
  sessionID: string;
  type: 'assistant';
  parts: LanePart[];
  error?: LaneErrorBody;
  time: { created: number; completed?: number };
};

/** 线上与持久化的统一消息类型，采用 AI SDK 的 UIMessage。 */
export type LaneMessage = UIMessage;
