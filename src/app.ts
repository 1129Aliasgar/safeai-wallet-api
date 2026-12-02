import express, { type Express, type RequestHandler } from 'express';
import type pg from 'pg';
import { errorHandler, notFoundHandler } from './middleware/errors.js';
import { requestId } from './middleware/request-id.js';
import { sendJSON } from './middleware/respond.js';
import type { LedgerRepository } from './repositories/ledger.repository.js';
import { apiRoutes } from './routes/index.js';

export interface AppDependencies {
  repo: LedgerRepository;
  /** The pool is only used by /healthz, to prove the database is reachable. */
  pool: pg.Pool;
}

/**
 * createApp builds the Express application. It opens no connections and starts
 * no timers, so a test can mount it on an ephemeral port.
 */
export function createApp({ repo, pool }: AppDependencies): Express {
  const app = express();
  app.disable('x-powered-by');

  app.use(requestId());

  const health: RequestHandler = async (_req, res) => {
    try {
      await pool.query('SELECT 1');
      sendJSON(res, 200, { status: 'ok' });
    } catch {
      sendJSON(res, 503, { status: 'unavailable' });
    }
  };
  app.get('/healthz', health);

  app.use(apiRoutes(repo));

  app.use(notFoundHandler());
  app.use(errorHandler());
  return app;
}
