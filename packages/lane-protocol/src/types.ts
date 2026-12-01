import type { LaneErrorBody } from './error';

/** SSE 每条 data 帧的信封，seq 用于去重与 Last-Event-ID 续传。 */
export type LaneEvent<T = unknown> = {
  id: string;
  seq: number;
  created: number;
  type: string;
  data: T;
};

export type SessionInfo = {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  location: string;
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

export type LaneMessage = LaneUserMessage | LaneAssistantMessage;

export type PermissionRequest = { id: string; toolName: string; input: unknown };
