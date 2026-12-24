import express, { Request, Response, NextFunction } from 'express';
import { randomUUID } from 'node:crypto';
import path from 'path';
import { createServer as createViteServer } from 'vite';
import { LLMClient } from './lib/core/llmClient';
import { logger } from './lib/core/logger';
import { assertSecretBoxConfiguration } from './server/services/crypto/secretBox';
import { forwardAsyncErrors } from './server/middleware/asyncErrors';
import { isConfiguredSecret, requireAdminAuth, requireAppAccess, apiLimiter } from './server/middleware/auth';

// Feature & Domain Routers
import { authRouter } from './server/routes/auth';
import { systemRouter } from './server/routes/system';
import { runsRouter } from './server/routes/runs';
import { leadsRouter } from './server/routes/leads';
import { outreachRouter } from './server/routes/outreach';
import { metricsRouter } from './server/routes/metrics';
import { webhooksRouter } from './server/routes/webhooks';
import { clientsRouter } from './server/routes/clients';
import { conversationsRouter } from './server/routes/conversations';
import { demoRouter } from './server/routes/demo';
import { proofRouter } from './server/routes/proof';
import { reviewsRouter } from './server/routes/reviews';
import { campaignsRouter } from './server/routes/campaigns';
import { calibrationRouter } from './server/routes/calibration';
import { repliesRouter } from './server/routes/replies';
import { deliveryAdaptersRouter } from './server/routes/deliveryAdapters';

// Background Job Workers & Engines
import { startBackgroundJobs, stopBackgroundJobs } from './server/workers/backgroundJobs';

async function startServer() {
  assertSecretBoxConfiguration();
  LLMClient.assertEmbeddingConfiguration();
  if (process.env.NODE_ENV === 'production') {
    const missing = ['DATABASE_URL'].filter((key) => !isConfiguredSecret(process.env[key]));
    if (missing.length) throw new Error(`Production configuration missing: ${missing.join(', ')}`);
  }

  const app = express();
  app.disable('x-powered-by');
  const PORT = process.env.PORT ? parseInt(process.env.PORT, 10) : 3000;

  // Security Headers Middleware
  app.use((req: Request, res: Response, next: NextFunction) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    if (process.env.NODE_ENV === 'production') {
      res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
      res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: https:; font-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'");
    }
    next();
  });

  // Meta & Webhooks raw body parser
  app.use('/webhooks/meta', express.raw({ type: 'application/json', limit: '512kb' }), webhooksRouter);
  app.use('/api/webhooks', express.raw({ type: 'application/json', limit: '512kb' }), webhooksRouter);

  // Standard Body Parser
  app.use(
    express.json({
      limit: '512kb',
      strict: true,
      verify: (req: any, _res, buf) => {
        req.rawBody = buf;
      },
    })
  );

  // Request Correlation Identifier
  app.use((req: Request, res: Response, next: NextFunction) => {
    const requestId = String(req.header('x-request-id') || randomUUID());
    (req as any).requestId = requestId;
    res.setHeader('x-request-id', requestId);
    next();
  });

  // Authentication & Public Routers
  app.use('/api/auth', authRouter);
  app.use(demoRouter);
  app.use(proofRouter);
  app.get('/robots.txt', (_req: Request, res: Response) => {
    res.type('text/plain').send('User-agent: *\nDisallow: /demo\nDisallow: /proof\n');
  });

  // Global API Gateway Protection & Rate Limiter
  app.use('/api', apiLimiter, (req, res, next) => {
    if (
      req.path.startsWith('/auth/session') ||
      req.path.startsWith('/webhooks') ||
      req.path.startsWith('/demo') ||
      req.path.startsWith('/proof')
    ) {
      return next();
    }
    return requireAppAccess(req, res, next);
  });

  // Core API Domain Routers
  app.use('/api/clients', requireAdminAuth, clientsRouter);
  app.use('/api/conversations', requireAdminAuth, conversationsRouter);
  app.use('/api', requireAdminAuth, reviewsRouter);
  app.use('/api', requireAdminAuth, campaignsRouter);
  app.use('/api', requireAdminAuth, calibrationRouter);
  app.use('/api/replies', requireAdminAuth, repliesRouter);
  app.use('/api/delivery', deliveryAdaptersRouter);
  app.use('/api', systemRouter);
  app.use('/api', runsRouter);
  app.use('/api', leadsRouter);
  app.use('/api', outreachRouter);
  app.use('/api', metricsRouter);

  // Central API Error Boundary
  app.use((err: any, req: Request, res: Response, _next: NextFunction) => {
    const requestId = (req as any).requestId || randomUUID();
    logger.error({ requestId, path: req.path, method: req.method, err: err?.message, stack: err?.stack }, 'Unhandled API error');
    if (res.headersSent) return;
    const status = Number.isInteger(err?.statusCode) && err.statusCode >= 400 && err.statusCode < 600 ? err.statusCode : 500;
    res.status(status).json({ error: status === 500 ? 'Internal server error' : (err?.message || 'Request failed'), code: err?.code || (status === 500 ? 'INTERNAL_ERROR' : 'REQUEST_ERROR'), requestId });
  });

  forwardAsyncErrors(app);

  // Vite Integration (Development vs Production)
  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        watch: { ignored: ['**/data/**'] },
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), 'dist');
    app.use(express.static(distPath, { maxAge: '1d' }));
    app.get('*', (req: Request, res: Response) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  // Start Server Listening & Background Workers
  const server = app.listen(PORT, '0.0.0.0', () => {
    logger.info(`[Prospera Engine] Server running in ${process.env.NODE_ENV || 'development'} mode on http://0.0.0.0:${PORT}`);
    startBackgroundJobs();
  });

  // Graceful Shutdown Handler
  let shuttingDown = false;
  let shutdownTimer: NodeJS.Timeout | undefined;
  const shutdown = (signal: string) => {
    if (shuttingDown) {
      logger.warn({ signal }, 'Shutdown already in progress; ignoring repeated termination signal');
      return;
    }
    shuttingDown = true;
    logger.info({ signal }, 'Received termination signal. Closing server...');

    stopBackgroundJobs();

    server.close(() => {
      if (shutdownTimer) clearTimeout(shutdownTimer);
      logger.info('HTTP server closed. Exiting process.');
      process.exit(0);
    });
    shutdownTimer = setTimeout(() => {
      logger.warn('Graceful shutdown timed out; forcing process exit');
      process.exit(1);
    }, 5000);
    shutdownTimer.unref();
  };

  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

// Work in the background that fails must not take the app and the running searches with it.
process.on('unhandledRejection', (reason: any) => {
  logger.error({ err: reason?.message || String(reason), stack: reason?.stack }, 'Background work failed');
});

startServer().catch((error) => {
  logger.fatal({ err: error?.message || String(error) }, 'The app could not start');
  process.exit(1);
});
