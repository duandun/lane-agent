import { createLaneClient, type LaneClient } from '@lane/lane-client';

export type { LaneClient };

/** 连接 Lane 内核所需的信息；目录是默认工作区。 */
export type Conn = {
  baseUrl: string;
  token: string;
  directory: string;
};

export const DEFAULT_CONN: Conn = {
  baseUrl: 'http://127.0.0.1:4096',
  token: '',
  // 空目录表示交给服务端自己的当前目录；桌面端启动时用 app 启动目录填上。
  directory: '',
};

export function makeClient(conn: Conn): LaneClient {
  return createLaneClient({ baseUrl: conn.baseUrl, token: conn.token });
}

export type Client = LaneClient;
