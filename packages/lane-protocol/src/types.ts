import type { UIMessage } from 'ai';
import type { LaneErrorBody, LaneStep, ModelRef } from './schemas';

/** 消息 metadata：服务端写入的展示与轨迹信息。 */
export type LaneMessageMetadata = {
  created: number;
  model?: ModelRef;
  agent?: string;
  steps?: LaneStep[];
  context?: string[];
  skills?: Array<{ id: string; name: string }>;
  /** 随消息上传到工作区的文件名，渲染为用户消息顶部的文件标签。 */
  files?: string[];
  compaction?: { reason: 'auto' | 'overflow'; before: number; after: number };
  stoppedByLimit?: boolean;
  output?: unknown;
  error?: LaneErrorBody;
  kind?: 'compaction' | 'notice';
};

/** 线上与持久化的统一消息类型，采用 AI SDK 的 UIMessage。 */
export type LaneMessage = UIMessage<LaneMessageMetadata>;
