import type { Request, Response } from 'express';
import { InvalidCursorError } from '@lane/lane-plugin';
import type { LaneErrorBody } from '@lane/lane-protocol';
import { ConfigApiError } from '../config/api';
import { LocationError } from '../workspace/locations';

export function fail(
  res: Response,
  status: number,
  code: LaneErrorBody['code'],
  message: string,
  retryable = false
): void {
  res.status(status).json({ code, message, retryable } satisfies LaneErrorBody);
}

/** 把 location/cursor 错误统一映射成 400，其它异常交给错误中间件。 */
export function route(
  fn: (req: Request, res: Response) => Promise<void> | void
): (req: Request, res: Response) => Promise<void> {
  return async (req, res) => {
    try {
      await fn(req, res);
    } catch (err) {
      if (err instanceof LocationError) return fail(res, 400, 'workspace', err.message);
      if (err instanceof InvalidCursorError) {
        return fail(res, 400, 'invalid-request', '非法的游标');
      }
      throw err;
    }
  };
}

/** 配置写操作的业务错误按状态码回给客户端；其它异常交给全局错误中间件。 */
export function configResult(res: Response, run: () => void): void {
  try {
    run();
    res.json({ ok: true });
  } catch (err) {
    if (err instanceof ConfigApiError) return fail(res, err.status, err.code, err.message);
    throw err;
  }
}
