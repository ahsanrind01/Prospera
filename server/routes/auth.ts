import { Router } from 'express';
import { accessGranted, isConfiguredSecret, safeTokenMatch, sessionCookie, runLimiter } from '../middleware/auth';

export const authRouter = Router();

authRouter.post('/session', runLimiter, (req, res) => {
  const cookies: string[] = [];
  for (const [name, secret, provided] of [
    ['prospera_app', process.env.APP_ACCESS_TOKEN, req.body?.appToken],
    ['prospera_admin', process.env.ADMIN_TOKEN, req.body?.adminToken],
  ]) {
    if (!isConfiguredSecret(secret) && process.env.NODE_ENV !== 'production') continue;
    if (typeof provided !== 'string' || !safeTokenMatch(provided, secret)) {
      return res.status(401).json({ error: 'Check the configured access tokens.' });
    }
    cookies.push(sessionCookie(name, secret!));
  }
  if (cookies.length) res.setHeader('Set-Cookie', cookies);
  return res.json({ authenticated: true });
});

authRouter.get('/session', (req, res) => {
  res.json({ authenticated: accessGranted(req) && accessGranted(req, true) });
});
