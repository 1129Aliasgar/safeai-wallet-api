import { expect, test } from 'vitest';
import { migrationsDir } from '../src/config.js';
import { migrate } from '../src/database/migrate.js';
import {
  balanceOf,
  createAccount,
  deposit,
  startTestApp,
  transfer,
} from './support/app.js';
import { TestDatabase } from './support/cluster.js';

test(
  'balances, transaction history and idempotency keys survive a restart',
  async () => {
    const db = await TestDatabase.start();
    try {
      const first = await startTestApp(db);
      let a: string;
      let b: string;
      let originalTransaction: string;
      try {
        a = await createAccount(first.base);
        b = await createAccount(first.base);
        expect((await deposit(first.base, a, 100_000)).status).toBe(201);
        expect((await deposit(first.base, b, 50_000)).status).toBe(201);

        const moved = await transfer(first.base, a, b, 30_000, 'persist-key');
        expect(moved.status).toBe(201);
        originalTransaction = moved.body.transactionId;
      } finally {
        // Stops the HTTP server and closes the pool: everything in memory is
        // gone, exactly as when the container restarts.
        await first.close();
      }

      const second = await startTestApp(db);
      try {
        expect(await balanceOf(second.base, a)).toBe(70_000);
        expect(await balanceOf(second.base, b)).toBe(80_000);

        const { rows } = await second.pool.query<{ count: number }>(
          'SELECT count(*)::int AS count FROM transactions',
        );
        expect(rows[0]!.count).toBe(3);

        // The idempotency record survived too: the same key replays instead of
        // moving another 30,000.
        const replay = await transfer(second.base, a, b, 30_000, 'persist-key');
        expect(replay.status).toBe(201);
        expect(replay.headers.get('idempotent-replayed')).toBe('true');
        expect(replay.body.transactionId).toBe(originalTransaction);

        expect(await balanceOf(second.base, a)).toBe(70_000);
        expect(await balanceOf(second.base, b)).toBe(80_000);

        // Migrations are idempotent: a restart applies nothing.
        expect(await migrate(second.pool, migrationsDir())).toEqual([]);
      } finally {
        await second.close();
      }
    } finally {
      db.stop();
    }
  },
  180_000,
);
