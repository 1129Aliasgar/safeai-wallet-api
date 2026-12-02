import { createApp } from './app.js';
import { loadConfig } from './config.js';
import { migrate } from './database/migrate.js';
import { createPool } from './database/pool.js';
import { LedgerRepository } from './repositories/ledger.repository.js';

async function main(): Promise<void> {
  const config = loadConfig();
  const pool = createPool(config.databaseUrl, config.dbMaxConns);

  // The API migrates itself on start: `docker compose up` needs no extra step,
  // and a restart re-runs nothing.
  const applied = await migrate(pool, config.migrationsDir);
  if (applied.length > 0) {
    console.log(`applied migrations: ${applied.join(', ')}`);
  }

  const app = createApp({ repo: new LedgerRepository(pool), pool });
  const server = app.listen(config.port, config.host, () => {
    console.log(`safeai-wallet-api listening on http://${config.host}:${config.port}`);
  });

  let stopping = false;
  const shutdown = (signal: string): void => {
    if (stopping) return;
    stopping = true;
    console.log(`${signal} received, shutting down`);
    server.close(() => {
      void pool.end().then(() => process.exit(0));
    });
  };
  process.once('SIGINT', () => shutdown('SIGINT'));
  process.once('SIGTERM', () => shutdown('SIGTERM'));
}

main().catch((err: unknown) => {
  console.error('startup failed:', err instanceof Error ? err.message : err);
  process.exit(1);
});
