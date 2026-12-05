import { Readable } from 'node:stream';
import type { RequestHandler } from 'express';
import { createUIMessageStreamResponse } from 'ai';
import { generateTextFor, streamGenerateFor } from '../../agent';
import type { ServerContext } from '../context';
import { fail, route } from '../http';

/** 非流式生成文本；stream=true 时返回 UI message stream。 */
export function generate(ctx: ServerContext): RequestHandler {
  return route(async (req, res) => {
    const location = await ctx.locationOf(req.query.location);
    const config = ctx.configOf(location);
    const prompt = req.body?.prompt;
    if (typeof prompt !== 'string' || !prompt) {
      return fail(res, 400, 'invalid-request', '缺少 prompt');
    }
    if (Buffer.byteLength(prompt, 'utf8') > 64 * 1024) {
      return fail(res, 400, 'invalid-request', 'prompt 超过 64KB');
    }
    const agentID =
      typeof req.body?.agent === 'string' && req.body.agent ? req.body.agent : undefined;
    const skill = typeof req.body?.skill === 'string' ? req.body.skill : undefined;

    // 流式生成给 useCompletion 用；非流式保持原 JSON 返回。
    if (req.body?.stream === true) {
      const abort = new AbortController();
      res.on('close', () => {
        if (!res.writableEnded) abort.abort();
      });
      const streamed = await streamGenerateFor({
        dev: ctx.opts.dev,
        config,
        modelRef: req.body?.model,
        agentID,
        prompt,
        system: req.body?.system,
        skill,
        resolveModel: ctx.plugins.resolveModel,
        supportsModel: ctx.plugins.supportsModel,
        abortSignal: abort.signal,
      });
      if (!streamed.ok) {
        const { status, code, message, retryable } = streamed.failure;
        return fail(res, status, code, message, retryable);
      }
      const response = createUIMessageStreamResponse({ stream: streamed.stream });
      for (const [key, value] of response.headers) res.setHeader(key, value);
      res.status(response.status);
      if (response.body) Readable.fromWeb(response.body as any).pipe(res);
      else res.end();
      return;
    }

    const result = await generateTextFor({
      config,
      modelRef: req.body?.model,
      agentID,
      prompt,
      system: req.body?.system,
      skill,
      resolveModel: ctx.plugins.resolveModel,
      supportsModel: ctx.plugins.supportsModel,
    });
    if (!result.ok) {
      const { status, code, message, retryable } = result.failure;
      return fail(res, status, code, message, retryable);
    }
    res.json({ text: result.text });
  });
}
