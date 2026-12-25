import { Request, Response, NextFunction } from 'express';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { rateLimit } from 'express-rate-limit';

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

/**
 * Without a password everybody who can open the address can use the app. That
 * is fine on your own computer only. APP_ACCESS_TOKEN is the name that older
 * .env files use.
 */
export const appPassword = () => process.env.APP_PASSWORD?.trim()
  || (isConfiguredSecret(process.env.APP_ACCESS_TOKEN) ? process.env.APP_ACCESS_TOKEN.trim() : null);

/** What a server that others can reach cannot do without. */
export const missingInProduction = (): string[] => [
  ...(isConfiguredSecret(process.env.DATABASE_URL) ? [] : ['DATABASE_URL']),
  ...(appPassword() ? [] : ['APP_PASSWORD']),
];

const COOKIE = 'prospera_session';
const SESSION_MS = 30 * 86_400_000;
const digest = (key: string, text: string) => createHmac('sha256', key).update(text).digest('hex');
const same = (left: string, right: string) => timingSafeEqual(Buffer.from(digest('compare', left)), Buffer.from(digest('compare', right)));

export const isPassword = (given: unknown) => typeof given === 'string' && same(given.trim(), appPassword() || '');

/** The ticket holds the day it ends and a signature made with the password, so a new password ends every session. */
export function sessionCookie(secure: boolean): string {
  const ends = String(Date.now() + SESSION_MS);
  return `${COOKIE}=${ends}.${digest(appPassword()!, ends)}; HttpOnly; Path=/; SameSite=Lax; Max-Age=${SESSION_MS / 1000}${secure ? '; Secure' : ''}`;
}

export function isLoggedIn(req: Request): boolean {
  const password = appPassword();
  if (!password) return true;
  const ticket = req.headers.cookie?.split(';').map((part) => part.trim()).find((part) => part.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1);
  const [ends = '', signature = ''] = (ticket || '').split('.');
  return Number(ends) > Date.now() && same(signature, digest(password, ends));
}

/** Meta and the tools on a client's website call these themselves, and a host asks if the app is alive. */
const OPEN = /^\/(?:health$|webhooks\/|delivery\/)/;

export const requireLogin = (req: Request, res: Response, next: NextFunction) =>
  isLoggedIn(req) || OPEN.test(req.path) ? next() : res.status(401).json({ error: 'Please log in again.', code: 'LOGIN_REQUIRED' });

export const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 10,
  skipSuccessfulRequests: true,
  message: { error: 'Too many wrong passwords. Try again in 15 minutes.' },
  standardHeaders: true,
  legacyHeaders: false,
});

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
