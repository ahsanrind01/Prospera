import type { Express, NextFunction, Request, Response } from 'express';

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
