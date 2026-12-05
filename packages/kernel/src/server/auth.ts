import { randomBytes, timingSafeEqual } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import type { LaneErrorBody } from '@lane/lane-protocol';

/**
 * 签发本地令牌：`<expiresAt>.<随机串>`。
 * 过期时间编码进令牌，createLaneServer 只拿 token 也能判断过期。
 */
export function issueToken(ttlMs: number): { token: string; expiresAt: number } {
  const expiresAt = Date.now() + ttlMs;
  return { token: `${expiresAt}.${randomBytes(32).toString('hex')}`, expiresAt };
}

function equal(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/** Bearer 校验；缺失、不匹配或过期一律 401，不回显细节。 */
export function requireToken(token: string) {
  const expiresAt = Number(token.split('.')[0]);
  return (req: Request, res: Response, next: NextFunction): void => {
    const provided = /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1];
    if (!provided || !equal(provided, token) || Date.now() >= expiresAt) {
      const body: LaneErrorBody = {
        code: 'auth',
        message: '鉴权失败或令牌已过期',
        retryable: false,
      };
      res.status(401).json(body);
      return;
    }
    next();
  };
}
