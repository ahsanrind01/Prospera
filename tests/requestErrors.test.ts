import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import express, { Router } from 'express';
import { forwardAsyncErrors } from '../server/middleware/asyncErrors';

/** A request that fails must get an answer. Before, it stopped the whole app and every search that was running. */
export async function testRequestErrors() {
  const seen: string[] = [];
  const router = Router();
  router.use(async (req, _res, next) => { if (req.query.token === 'broken') throw new Error('the check failed'); next(); });
  router.get('/lead', async () => { throw new Error('the database did not answer'); });
  router.get('/plain', () => { throw new Error('a plain error'); });
  router.get('/fine', async (_req, res) => { res.json({ ok: true }); });

  const app = express();
  app.use('/api', (_req, _res, next) => next(), router);
  app.use((err: Error, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    seen.push(err.message);
    res.status(500).json({ error: 'Internal server error' });
  });
  forwardAsyncErrors(app);

  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  const ask = async (path: string) => (await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api${path}`, { signal: AbortSignal.timeout(2000) })).status;
  try {
    assert.deepEqual([await ask('/lead'), await ask('/plain'), await ask('/fine?token=broken'), await ask('/fine')], [500, 500, 500, 200]);
    assert.deepEqual(seen, ['the database did not answer', 'a plain error', 'the check failed']);
  } finally {
    server.close();
  }
  console.log('✅ A failed request gets an answer and the app goes on.');
}
