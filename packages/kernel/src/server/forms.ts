import type { AskForm } from '@lane/lane-plugin';
import type { LaneFormAnswer } from '@lane/lane-protocol';

export type FormReplyResult = 'ok' | 'settled' | 'missing';

export type FormRegistry = {
  /** 挂起一次提问；用户回答或 abort 只结算一次。 */
  ask: AskForm;
  /** 取消或删除会话时，把该会话未回答的表单按取消结算。 */
  cancelSession(sessionID: string): void;
  /** 提交答案；settled 表示同一表单已处理，missing 表示不存在或不属于该会话。 */
  reply(sessionID: string, formID: string, answer: LaneFormAnswer): FormReplyResult;
};

type PendingForm = { sessionID: string; resolve: (answer: LaneFormAnswer) => void };

/** pending / settled 表单的唯一所有者；路由不再直接接触两个 Map。 */
export function createFormRegistry(): FormRegistry {
  const pending = new Map<string, PendingForm>();
  const settled = new Map<string, string>();

  const ask: AskForm = (form, { formID, signal }) =>
    new Promise((resolve) => {
      const settle = (answer: LaneFormAnswer): void => {
        pending.delete(formID);
        if (!answer.cancel) settled.set(formID, form.sessionID);
        signal?.removeEventListener('abort', onAbort);
        resolve(answer);
      };
      const onAbort = (): void => settle({ formID, cancel: true });
      pending.set(formID, { sessionID: form.sessionID, resolve: settle });
      signal?.addEventListener('abort', onAbort, { once: true });
    });

  return {
    ask,
    cancelSession(sessionID) {
      for (const [formID, form] of pending) {
        if (form.sessionID === sessionID) form.resolve({ formID, cancel: true });
      }
    },
    reply(sessionID, formID, answer) {
      const form = pending.get(formID);
      if (form && form.sessionID === sessionID) {
        form.resolve(answer);
        return 'ok';
      }
      return settled.get(formID) === sessionID ? 'settled' : 'missing';
    },
  };
}
