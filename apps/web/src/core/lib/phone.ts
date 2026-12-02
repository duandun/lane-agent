import type { PhoneMessage } from '@lane/protocol';
import { LIMITS } from '@lane/protocol';
import type { Block } from './blocks';
import { toolFileDiff } from './diff';
import { BASE_URL, PHONE_CODE_KEY, joinPhoneRoom } from './socket';

export type PhonePairing = {
  code: string;
  url: string;
  qr: string;
  expiresAt: number;
};

/** 配对码是否还在有效期内。 */
export function pairingActive(pair: PhonePairing | null, now = Date.now()): boolean {
  return !!pair && pair.expiresAt > now;
}

/**
 * 同步给手机的对话快照：保留 user / assistant / system / 文件改动，
 * 跳过 reasoning 和普通工具调用（即 UI 里的 activity 组）。
 */
export function toPhoneMessages(blocks: Block[]): PhoneMessage[] {
  const messages: PhoneMessage[] = [];
  for (const block of blocks) {
    if (block.kind === 'user') {
      messages.push({ role: 'user', text: block.text });
    } else if (block.kind === 'text') {
      messages.push({ role: 'assistant', text: block.text });
    } else if (block.kind === 'notice') {
      messages.push({ role: 'system', text: block.text });
    } else if (block.kind === 'tool') {
      const diff = toolFileDiff(block.name, block.input);
      if (diff) messages.push({ role: 'change', text: `修改文件：${diff.path}` });
    }
  }
  return messages.filter((message) => message.text.trim()).slice(-LIMITS.syncMessages);
}

/**
 * Ask lane-serve for a fresh phone pairing: a six-digit code plus the
 * broadcast URL rendered as a QR data URL. 局域网候选和 token 会一起写进
 * 二维码 URL，手机优先直连，失败再回退中继。
 */
export async function requestPhonePairing(hints?: {
  lan: string[];
  token: string;
}): Promise<PhonePairing> {
  const response = await fetch(`${BASE_URL}/api/agent/pair`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(hints ?? {}),
  });
  const data = (await response.json().catch(() => null)) as
    | (Partial<PhonePairing> & {
        error?: string;
      })
    | null;
  if (!response.ok || !data?.code || !data.qr) {
    throw new Error(data?.error ?? `请求失败（HTTP ${response.status}）`);
  }
  sessionStorage.setItem(PHONE_CODE_KEY, data.code);
  joinPhoneRoom(data.code);
  // 旧版中继不返回 expiresAt，按服务端同样的 2 小时 TTL 兜底。
  const expiresAt =
    typeof data.expiresAt === 'number' ? data.expiresAt : Date.now() + 2 * 60 * 60 * 1000;
  return { code: data.code, url: data.url ?? '', qr: data.qr, expiresAt };
}
