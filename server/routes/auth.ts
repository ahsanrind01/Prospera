import { Router, Request, Response } from 'express';
import { appPassword, isLoggedIn, isPassword, loginLimiter, sessionCookie } from '../middleware/auth';

export const authRouter = Router();

authRouter.get('/session', (req: Request, res: Response) => {
  res.json({ loggedIn: isLoggedIn(req) });
});

authRouter.post('/session', loginLimiter, (req: Request, res: Response) => {
  if (appPassword()) {
    if (!isPassword(req.body?.password)) return res.status(401).json({ error: 'This is not the right password.', code: 'WRONG_PASSWORD' });
    res.setHeader('set-cookie', sessionCookie(req.secure || req.header('x-forwarded-proto') === 'https'));
  }
  res.json({ loggedIn: true });
});
