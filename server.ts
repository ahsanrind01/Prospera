import express, { Request, Response } from 'express';
import path from 'path';
import { createServer as createViteServer } from 'vite';
import { LLMClient } from './lib/core/llmClient';
import { logger } from './lib/core/logger';
import { assertSecretBoxConfiguration } from './server/services/crypto/secretBox';
import { createApp } from './server/app';
import { isConfiguredSecret } from './server/middleware/auth';

// Background Job Workers & Engines
import { startBackgroundJobs, stopBackgroundJobs } from './server/workers/backgroundJobs';

async function startServer() {
  assertSecretBoxConfiguration();
  LLMClient.assertEmbeddingConfiguration();
  if (process.env.NODE_ENV === 'production') {
    const missing = ['DATABASE_URL'].filter((key) => !isConfiguredSecret(process.env[key]));
    if (missing.length) throw new Error(`Production configuration missing: ${missing.join(', ')}`);
  }

  const app = createApp();
  const PORT = process.env.PORT ? parseInt(process.env.PORT, 10) : 3000;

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
