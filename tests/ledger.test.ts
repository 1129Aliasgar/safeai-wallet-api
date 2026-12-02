import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { LedgerRepository } from '../src/repositories/ledger.repository.js';
import {
  balanceOf,
  createAccount,
  deposit,
  settlementAccountId,
  startTestApp,
  totalWalletBalance,
  type TestApp,
} from './support/app.js';
import { TestDatabase } from './support/cluster.js';

describe('ledger invariants', () => {
  let db: TestDatabase;
  let app: TestApp;

  beforeAll(async () => {
    db = await TestDatabase.start();
    app = await startTestApp(db);
  }, 180_000);

  afterAll(async () => {
    await app?.close();
    db?.stop();
  });

  test('an unbalanced transaction is rejected by the database', async () => {
    const wallet = await createAccount(app.base);
    const client = await app.pool.connect();
    try {
      await client.query('BEGIN');
      const { rows } = await client.query<{ id: string }>(
        `INSERT INTO transactions (description) VALUES ('broken') RETURNING id`,
      );
      await client.query(
        `INSERT INTO entries (transaction_id, account_id, direction, amount)
         VALUES ($1, $2, 'credit', 100)`,
        [rows[0]!.id, wallet],
      );
      await expect(client.query('COMMIT')).rejects.toThrow(/not balanced/);
    } finally {
      await client.query('ROLLBACK').catch(() => {});
      client.release();
    }

    expect(await balanceOf(app.base, wallet)).toBe(0);
  });

  test('the ledger is append-only', async () => {
    const wallet = await createAccount(app.base);
    expect((await deposit(app.base, wallet, 1000)).status).toBe(201);

    await expect(app.pool.query('UPDATE entries SET amount = 1')).rejects.toThrow(/append-only/);
    await expect(app.pool.query('DELETE FROM entries')).rejects.toThrow(/append-only/);
    await expect(app.pool.query('DELETE FROM transactions')).rejects.toThrow(/append-only/);
  });

  test('a failed posting rolls the whole transaction back', async () => {
    const wallet = await createAccount(app.base);
    expect((await deposit(app.base, wallet, 1000)).status).toBe(201);

    const before = await totalWalletBalance(app.pool);
    const repo = new LedgerRepository(app.pool);

    // The second entry points at an account that does not exist, so its
    // foreign key fails after the transaction row and the first entry were
    // written. Nothing may survive.
    await expect(
      repo.transaction(async (tx) => {
        const settlement = await tx.settlementAccount();
        await tx.postTransaction('doomed', [
          { accountId: settlement!.id, direction: 'debit', amount: 500n },
          { accountId: randomUUID(), direction: 'credit', amount: 500n },
        ]);
      }),
    ).rejects.toThrow();

    expect(await totalWalletBalance(app.pool)).toBe(before);
    const { rows } = await app.pool.query<{ count: number }>(
      `SELECT count(*)::int AS count FROM transactions WHERE description = 'doomed'`,
    );
    expect(rows[0]!.count).toBe(0);
    expect(await balanceOf(app.base, wallet)).toBe(1000);
  });

  test('a wallet cannot be posted below zero, but the settlement account can', async () => {
    const wallet = await createAccount(app.base);
    expect((await deposit(app.base, wallet, 100)).status).toBe(201);
    const settlement = await settlementAccountId(app.pool);

    const client = await app.pool.connect();
    try {
      await client.query('BEGIN');
      const { rows } = await client.query<{ id: string }>(
        `INSERT INTO transactions (description) VALUES ('overspend') RETURNING id`,
      );
      await client.query(
        `INSERT INTO entries (transaction_id, account_id, direction, amount)
         VALUES ($1, $2, 'debit', 500), ($1, $3, 'credit', 500)`,
        [rows[0]!.id, wallet, settlement],
      );
      await expect(client.query('COMMIT')).rejects.toThrow(/negative balance/);
    } finally {
      await client.query('ROLLBACK').catch(() => {});
      client.release();
    }

    expect(await balanceOf(app.base, wallet)).toBe(100);

    // Deposits debit the settlement account, so it is negative by design.
    const { rows } = await app.pool.query<{ balance: string }>(
      'SELECT balance::text FROM account_balances WHERE account_id = $1',
      [settlement],
    );
    expect(BigInt(rows[0]!.balance)).toBeLessThan(0n);
  });

  test('every transaction in the database is balanced', async () => {
    const from = await createAccount(app.base);
    const to = await createAccount(app.base);
    expect((await deposit(app.base, from, 9000)).status).toBe(201);

    const client = await app.pool.connect();
    try {
      await client.query('BEGIN');
      const { rows } = await client.query<{ id: string }>(
        `INSERT INTO transactions (description) VALUES ('probe') RETURNING id`,
      );
      await client.query(
        `INSERT INTO entries (transaction_id, account_id, direction, amount)
         VALUES ($1, $2, 'debit', 100), ($1, $3, 'credit', 100)`,
        [rows[0]!.id, from, to],
      );
      await client.query('COMMIT');
    } finally {
      client.release();
    }

    const { rows } = await app.pool.query<{ count: number }>(
      `SELECT count(*)::int AS count FROM (
         SELECT transaction_id FROM entries
         GROUP BY transaction_id
         HAVING sum(CASE direction WHEN 'debit' THEN amount ELSE -amount END) <> 0
       ) AS unbalanced`,
    );
    expect(rows[0]!.count).toBe(0);
  });
});
