import { Router, Request, Response } from 'express';
import { z } from 'zod';
import { safeTokenMatch, parseCookie, sessionCookie } from '../middleware/auth';

export const authRouter = Router();

authRouter.post('/session', async (_req: Request, res: Response) => {
  return res.json({ authenticated: true });
});

authRouter.get('/session', (_req: Request, res: Response) => {
  return res.json({ authenticated: true });
});
