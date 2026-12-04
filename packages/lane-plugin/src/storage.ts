import { z } from 'zod';
import type { LaneMessage } from '@lane/lane-protocol';

/** 会话行：只存展示与排序需要的字段；archived 为空表示未归档。 */
export const StoredSessionSchema = z.object({
  /** 会话 id。 */
  id: z.string(),
  /** 所属工作区的 canonical 目录。 */
  location: z.string(),
  /** 展示标题。 */
  title: z.string(),
  /** 创建时间（毫秒）。 */
  createdAt: z.number(),
  /** 最后更新时间（毫秒），会话列表按它倒序。 */
  updatedAt: z.number(),
  /** 归档时间；存在即已归档。 */
  archived: z.number().optional(),
});
export type StoredSession = z.infer<typeof StoredSessionSchema>;

/** 游标格式非法；server 层据此映射为 400。 */
export class InvalidCursorError extends Error {
  constructor() {
    super('非法的游标');
    this.name = 'InvalidCursorError';
  }
}

/** truncateAfter 指定的消息不存在。 */
export class MessageNotFoundError extends Error {
  constructor(id: string) {
    super(`消息不存在：${id}`);
    this.name = 'MessageNotFoundError';
  }
}

/** 会话分页查询；cursor 对内核不透明，由 provider 编码/校验。 */
export type SessionListQuery = {
  /** 只看某个工作区。 */
  location?: string;
  /** 单页上限，provider 收敛到 1..200。 */
  limit: number;
  /** 上一页返回的游标。 */
  cursor?: string;
  /** 是否查归档会话。 */
  archived?: boolean;
};

/** 会话列表一页。 */
export type SessionPage = {
  data: StoredSession[];
  next: string | null;
};

/** 消息列表一页，按 seq 从新到旧。 */
export type MessagePage = {
  data: LaneMessage[];
  next: string | null;
};

/** 写回本轮历史时的合并选项。 */
export type MessageMergeOptions = {
  /** 删除该消息之后的所有消息（重新生成）。 */
  truncateAfter?: string;
  /** 用本次消息的 metadata 覆盖已有值，而不是保留旧值。 */
  authoritativeMetadata?: boolean;
};

/** 打开存储时的宿主参数。 */
export type StorageOpenOptions = {
  /** 内核数据目录；provider 在此存放数据库/文件。 */
  dataDir: string;
  /** 插件配置；由 manifest.configSchema 校验后传入。 */
  config?: unknown;
};

/**
 * 会话/消息持久化契约。所有方法异步；provider 拥有 schema、迁移和游标编码。
 * 排序约定：会话按 updated DESC, id DESC；消息按 seq DESC。
 */
export type SessionStore = {
  /** 关闭并释放底层资源；重复调用应安全或抛出明确错误。 */
  close: () => Promise<void>;
  /** 新建会话并返回存储行；时间戳由 provider 生成。 */
  createSession: (input: { location: string; title: string }) => Promise<StoredSession>;
  /** 按 id 读取会话；不存在返回 undefined。 */
  getSession: (id: string) => Promise<StoredSession | undefined>;
  /** 按 updated DESC, id DESC 分页；cursor 由 provider 编码/校验。 */
  listSessions: (input: SessionListQuery) => Promise<SessionPage>;
  /** 只修改标题并递增 updated；会话不存在返回 undefined。 */
  updateSessionTitle: (id: string, title: string) => Promise<StoredSession | undefined>;
  /** 删除会话及其消息；不存在返回 false。 */
  deleteSession: (id: string) => Promise<boolean>;
  /** 原子追加，返回分配的递增 seq，并递增会话 updated。 */
  appendMessage: (sessionID: string, message: LaneMessage) => Promise<{ seq: number }>;
  /** 按 id 合并消息；原子执行；支持 truncateAfter 和 metadata 保留规则。 */
  mergeMessages: (
    sessionID: string,
    messages: LaneMessage[],
    options?: MessageMergeOptions
  ) => Promise<void>;
  /** 原子替换整个会话的消息，seq 按数组顺序为 1..n。 */
  replaceMessages: (sessionID: string, messages: LaneMessage[]) => Promise<void>;
  /** 按 seq DESC 分页读取消息；cursor 由 provider 编码/校验。 */
  listMessages: (
    sessionID: string,
    options: { limit: number; cursor?: string }
  ) => Promise<MessagePage>;
  /** 读取会话全部消息，按 seq 升序。 */
  listAllMessages: (sessionID: string) => Promise<LaneMessage[]>;
  /** 会话总数。 */
  countSessions: () => Promise<number>;
  /** 读取键值元数据（迁移标记等）。 */
  getMeta: (key: string) => Promise<string | undefined>;
  /** 写入或覆盖键值元数据。 */
  setMeta: (key: string, value: string) => Promise<void>;
};

/** 存储提供者；一个内核实例只激活一个。 */
export type StorageProvider = {
  /** provider id，由 profile/config 选择。 */
  id: string;
  /** 打开存储；失败必须释放已获取的资源并抛出。 */
  open: (options: StorageOpenOptions) => Promise<SessionStore>;
};
