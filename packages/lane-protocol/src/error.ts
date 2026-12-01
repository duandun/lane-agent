/** 统一错误分类，HTTP body 与 assistant 消息的 error 字段共用。 */
export type LaneErrorBody = {
  code: 'auth' | 'quota' | 'workspace' | 'upstream' | 'invalid-request' | 'not-found' | 'internal';
  message: string;
  retryable: boolean;
};
