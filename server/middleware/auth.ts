import { Request, Response, NextFunction } from 'express';
import { timingSafeEqual } from 'node:crypto';
import { rateLimit } from 'express-rate-limit';
import { logger } from '../../lib/core/logger';

export function isConfiguredSecret(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const normalized = value.trim().toLowerCase();
  return Boolean(normalized) && ![
    'your_application_access_token_here',
    'your_admin_token_here',
    'your_admin_secret_token_here',
    'your_database_url_here',
    'your_application_token_here',
    'change_me',
    'changeme',
  ].includes(normalized) && !normalized.startsWith('your_') && !normalized.startsWith('my_');
}

export function parseCookie(header: string | undefined, name: string): string | null {
  const value = header?.split(';').map((part) => part.trim()).find((part) => part.startsWith(`${name}=`));
  if (!value) return null;
  try { return decodeURIComponent(value.slice(name.length + 1)); }
  catch { return null; }
}

export function safeTokenMatch(provided: string | null, expected: string | undefined): boolean {
  if (!provided || !expected) return false;
  const left = Buffer.from(provided);
  const right = Buffer.from(expected);
  return left.length === right.length && timingSafeEqual(left, right);
}

export function sessionCookie(name: string, token: string, secure = process.env.NODE_ENV === 'production'): string {
  return `${name}=${encodeURIComponent(token)}; HttpOnly; Path=/; SameSite=Lax; Max-Age=28800${secure ? '; Secure' : ''}`;
}

export function accessGranted(req: Request, admin = false) {
  const secret = admin ? process.env.ADMIN_TOKEN : process.env.APP_ACCESS_TOKEN;
  if (!isConfiguredSecret(secret)) return process.env.NODE_ENV !== 'production';
  const cookie = parseCookie(req.headers.cookie, admin ? 'prospera_admin' : 'prospera_app');
  const header = admin ? req.get('X-Admin-Token') : req.get('Authorization')?.replace(/^Bearer /i, '');
  return safeTokenMatch(cookie, secret) || safeTokenMatch(header || null, secret);
}

export const requireAdminAuth = (req: Request, res: Response, next: NextFunction) => {
  if (accessGranted(req, true)) return next();
  res.status(401).json({ error: 'Operator sign-in required.' });
};

export const requireAppAccess = (req: Request, res: Response, next: NextFunction) => {
  if (accessGranted(req)) return next();
  res.status(401).json({ error: 'Sign in to Prospera.' });
};

export const runLimiter = rateLimit({
  windowMs: 60 * 1000, // 1 minute
  max: 5, // Limit each IP to 5 run requests per minute
  message: { error: 'Too many run requests created from this IP, please try again after a minute.' },
  standardHeaders: true,
  legacyHeaders: false,
});

export const outreachLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 30,
  message: { error: 'Outreach action limit reached. Try again later.' },
  standardHeaders: true,
  legacyHeaders: false,
});

export const apiLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 120,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many API requests. Please try again shortly.' },
});
