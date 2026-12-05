import type { SessionInfo } from '@lane/lane-protocol';
import type { StoredSession } from '@lane/lane-plugin';

/** 会话行 → 协议里的 SessionInfo。 */
export function toInfo(session: StoredSession): SessionInfo {
  return {
    id: session.id,
    title: session.title,
    createdAt: session.createdAt,
    updatedAt: session.updatedAt,
    location: session.location,
  };
}
