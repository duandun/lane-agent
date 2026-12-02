import type { LaneMessage, ModelRef } from '@lane/lane-protocol';
import type { PendingOpen } from './store';

export type BootAction =
  | { kind: 'open'; sessionID: string }
  | { kind: 'create' }
  | { kind: 'latest' };

/** 打开工作区时先消费 store.pending，再退回最近会话。 */
export function bootAction(pending: PendingOpen | null | undefined): BootAction {
  if (pending?.sessionID) return { kind: 'open', sessionID: pending.sessionID };
  if (pending?.create) return { kind: 'create' };
  return { kind: 'latest' };
}

/** 用户没显式选模型时，显示服务端最近一次实际使用的模型。 */
export function displayModel(
  selected: ModelRef | null,
  messages: LaneMessage[]
): ModelRef | null {
  if (selected) return selected;
  for (let i = messages.length - 1; i >= 0; i--) {
    const model = messages[i].metadata?.model;
    if (model) return model;
  }
  return null;
}
