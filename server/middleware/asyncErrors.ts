import { randomUUID } from 'node:crypto';
import type { Express, NextFunction, Request, Response } from 'express';
import { logger } from '../../lib/core/logger';

type Handler = (req: Request, res: Response, next: NextFunction) => unknown;
type Layer = { handle: Handler & { stack?: Layer[] }; route?: { stack: Layer[] } };

/**
 * Express 4 does not notice when an async handler fails: the browser waits for
 * an answer that never comes, and Node stops the whole app, together with every
 * search that is running. This passes such an error on to the error handler.
 * Call it after all routes and before anything that is not Express.
 */
export function forwardAsyncErrors(app: Express): void {
  const visit = (layers: Layer[]) => {
    for (const layer of layers) {
      const inner = layer.route?.stack ?? layer.handle.stack;
      if (inner) {
        visit(inner);
        continue;
      }
      const { handle } = layer;
      if (handle.length > 3) continue; // an error handler
      layer.handle = (req, res, next) => Promise.resolve(handle(req, res, next)).catch(next);
    }
  };
  visit((app as unknown as { _router: { stack: Layer[] } })._router.stack);
}

/** What the browser gets when a route fails. An error with a status of its own also says why. */
export function answerError(err: any, req: Request, res: Response, _next: NextFunction): void {
  const requestId = (req as any).requestId || randomUUID();
  logger.error({ requestId, path: req.path, method: req.method, err: err?.message, stack: err?.stack }, 'Unhandled API error');
  if (res.headersSent) return;
  const status = Number.isInteger(err?.statusCode) && err.statusCode >= 400 && err.statusCode < 600 ? err.statusCode : 500;
  res.status(status).json({ error: status === 500 ? 'Internal server error' : (err?.message || 'Request failed'), code: err?.code || (status === 500 ? 'INTERNAL_ERROR' : 'REQUEST_ERROR'), requestId });
}
