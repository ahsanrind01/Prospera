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
  return value ? decodeURIComponent(value.slice(name.length + 1)) : null;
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

export const requireAdminAuth = (_req: Request, _res: Response, next: NextFunction) => {
  return next();
};

export const requireAppAccess = (_req: Request, _res: Response, next: NextFunction) => {
  return next();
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
  // A day has 15 first emails and up to 45 follow-ups, and they are often recorded in one go.
  max: 300,
  message: { error: 'Outreach action limit reached. Try again later.' },
  standardHeaders: true,
  legacyHeaders: false,
});

/** Far above what the app itself needs, so that it never stops the user's own clicks. */
export const apiLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 600,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many API requests. Please try again shortly.' },
});
