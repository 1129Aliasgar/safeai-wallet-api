import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  balanceOf,
  createAccount,
  deposit,
  startTestApp,
  totalWalletBalance,
  transfer,
  walletBalances,
  type TestApp,
} from './support/app.js';
import { TestDatabase } from './support/cluster.js';

describe('concurrent transfers', () => {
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

  /** funded creates a wallet holding amount paise. */
  async function funded(amount: number): Promise<string> {
    const accountId = await createAccount(app.base);
    if (amount > 0) {
      const res = await deposit(app.base, accountId, amount);
      expect(res.status).toBe(201);
    }
    return accountId;
  }

  test('two transfers that together overdraw the account: exactly one wins', async () => {
    const a = await funded(100_000);
    const b = await funded(0);
    const c = await funded(0);

    // Real concurrent HTTP requests, each with its own database connection.
    const results = await Promise.all([
      transfer(app.base, a, b, 80_000),
      transfer(app.base, a, c, 80_000),
    ]);

    const statuses = results.map((res) => res.status).sort();
    expect(statuses).toEqual([201, 422]);
    const refused = results.find((res) => res.status === 422)!;
    expect(refused.body.error.code).toBe('insufficient_funds');

    expect(await balanceOf(app.base, a)).toBe(20_000);
    expect(await balanceOf(app.base, b)).toBe(80_000);
    expect(await balanceOf(app.base, c)).toBe(0);

    // Money is conserved, and no wallet went negative.
    expect(await totalWalletBalance(app.pool)).toBe(100_000n);
    for (const balance of await walletBalances(app.pool)) {
      expect(BigInt(balance)).toBeGreaterThanOrEqual(0n);
    }
  });

  test('many concurrent affordable transfers all succeed and conserve money', async () => {
    const a = await funded(100_000);
    const b = await funded(0);
    const before = await totalWalletBalance(app.pool);

    const results = await Promise.all(
      Array.from({ length: 20 }, () => transfer(app.base, a, b, 5000)),
    );
    expect(results.every((res) => res.status === 201)).toBe(true);

    expect(await balanceOf(app.base, a)).toBe(0);
    expect(await balanceOf(app.base, b)).toBe(100_000);
    expect(await totalWalletBalance(app.pool)).toBe(before);
  });

  test('an over-committed account funds only the transfers it can afford', async () => {
    const before = await totalWalletBalance(app.pool);
    const a = await funded(30_000);
    const b = await funded(0);

    const results = await Promise.all(
      Array.from({ length: 10 }, () => transfer(app.base, a, b, 10_000)),
    );
    const succeeded = results.filter((res) => res.status === 201);
    const refused = results.filter((res) => res.status === 422);

    expect(succeeded).toHaveLength(3);
    expect(refused).toHaveLength(7);
    expect(refused.every((res) => res.body.error.code === 'insufficient_funds')).toBe(true);

    expect(await balanceOf(app.base, a)).toBe(0);
    expect(await balanceOf(app.base, b)).toBe(30_000);
    // The funding deposit added 30,000 to the wallets; the transfers only moved it.
    expect(await totalWalletBalance(app.pool)).toBe(before + 30_000n);
  });

  test('opposite-direction transfers conserve money and never overdraw', async () => {
    const a = await funded(50_000);
    const b = await funded(50_000);
    const before = await totalWalletBalance(app.pool);

    const requests = [
      ...Array.from({ length: 5 }, () => transfer(app.base, a, b, 5000)),
      ...Array.from({ length: 5 }, () => transfer(app.base, b, a, 5000)),
    ];
    const results = await Promise.all(requests);
    expect(results.every((res) => res.status === 201)).toBe(true);

    expect(await totalWalletBalance(app.pool)).toBe(before);
    expect(Number(await balanceOf(app.base, a)) + Number(await balanceOf(app.base, b))).toBe(100_000);
    for (const balance of await walletBalances(app.pool)) {
      expect(BigInt(balance)).toBeGreaterThanOrEqual(0n);
    }
  });
});
