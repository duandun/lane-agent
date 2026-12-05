import type { RequestHandler } from 'express';

export const health: RequestHandler = (_req, res) => {
  res.json({
    version: '0.1.0',
    capabilities: ['sessions', 'chat', 'models', 'agents', 'skills', 'files', 'forms', 'plugins'],
  });
};
