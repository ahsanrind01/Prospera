import { randomBytes } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';

const POLICY = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; img-src 'self' data: https:; font-src 'self' data: https://fonts.gstatic.com; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'";

export function securityHeaders(_req: Request, res: Response, next: NextFunction): void {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  if (process.env.NODE_ENV === 'production') {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    res.setHeader('Content-Security-Policy', POLICY);
  }
  next();
}

/**
 * In production the browser runs no script that is written inside a page. The
 * demo and the page for a lead have one each, so this answer allows exactly
 * that one: put the returned value into its nonce attribute. Without it the
 * demo chat does nothing when somebody writes to it.
 */
export function allowPageScript(res: Response): string {
  const nonce = randomBytes(16).toString('base64');
  const policy = res.getHeader('Content-Security-Policy');
  if (policy) res.setHeader('Content-Security-Policy', String(policy).replace("script-src 'self'", `script-src 'nonce-${nonce}'`));
  return nonce;
}
