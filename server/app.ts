import { randomUUID } from 'node:crypto';
import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import { answerError, forwardAsyncErrors } from './middleware/asyncErrors';
import { apiLimiter, requireLogin } from './middleware/auth';
import { authRouter } from './routes/auth';
import { calibrationRouter } from './routes/calibration';
import { campaignsRouter } from './routes/campaigns';
import { clientsRouter } from './routes/clients';
import { conversationsRouter } from './routes/conversations';
import { deliveryAdaptersRouter } from './routes/deliveryAdapters';
import { demoRouter } from './routes/demo';
import { leadsRouter } from './routes/leads';
import { metricsRouter } from './routes/metrics';
import { outreachRouter } from './routes/outreach';
import { proofRouter } from './routes/proof';
import { repliesRouter } from './routes/replies';
import { reviewsRouter } from './routes/reviews';
import { runsRouter } from './routes/runs';
import { securityHeaders } from './middleware/securityHeaders';
import { systemRouter } from './routes/system';
import { webhooksRouter } from './routes/webhooks';

/** Everything that the app answers. Starting it is the job of server.ts, so that a test can ask the real thing. */
export function createApp(): Express {
  const app = express();
  app.disable('x-powered-by');
  app.use(securityHeaders);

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

  // Open to everybody: the login and the pages that the emails link to
  app.use('/api/auth', authRouter);
  app.use(demoRouter);
  app.use(proofRouter);
  app.get('/robots.txt', (_req: Request, res: Response) => {
    res.type('text/plain').send('User-agent: *\nDisallow: /demo\nDisallow: /proof\n');
  });

  // From here on only the user, when APP_PASSWORD is set
  app.use('/api', apiLimiter, requireLogin);

  // Core API Domain Routers
  app.use('/api/clients', clientsRouter);
  app.use('/api/conversations', conversationsRouter);
  app.use('/api', reviewsRouter);
  app.use('/api', campaignsRouter);
  app.use('/api', calibrationRouter);
  app.use('/api/replies', repliesRouter);
  app.use('/api/delivery', deliveryAdaptersRouter);
  app.use('/api', systemRouter);
  app.use('/api', runsRouter);
  app.use('/api', leadsRouter);
  app.use('/api', outreachRouter);
  app.use('/api', metricsRouter);

  app.use(answerError);
  forwardAsyncErrors(app);
  return app;
}
