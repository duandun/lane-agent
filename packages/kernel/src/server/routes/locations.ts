import type { RequestHandler } from 'express';
import { resolveLocation } from '../../workspace/locations';
import { route } from '../http';

export const resolveLocationRoute: RequestHandler = route(async (req, res) => {
  const path = typeof req.query.path === 'string' ? req.query.path : '';
  const location = await resolveLocation(path);
  res.json({ location });
});
