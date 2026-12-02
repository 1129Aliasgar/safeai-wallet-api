import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  balanceOf,
  call,
  createAccount,
  deposit,
  settlementAccountId,
  startTestApp,
  totalWalletBalance,
  transfer,
  type TestApp,
} from './support/app.js';
import { TestDatabase } from './support/cluster.js';

describe('transfers', () => {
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

  test('a transfer moves money between both wallets', async () => {
    const from = await funded(100_000);
    const to = await funded(50_000);

    const res = await transfer(app.base, from, to, 30_000);
    expect(res.status).toBe(201);
    expect(res.body.fromAccountId).toBe(from);
    expect(res.body.toAccountId).toBe(to);
    expect(res.body.amount).toBe(30_000);
    expect(typeof res.body.transactionId).toBe('string');

    expect(await balanceOf(app.base, from)).toBe(70_000);
    expect(await balanceOf(app.base, to)).toBe(80_000);
  });

  test('a transfer for more than the balance is refused and changes nothing', async () => {
    const from = await funded(100_000);
    const to = await funded(50_000);

    const res = await transfer(app.base, from, to, 90_000 + 20_000);
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('insufficient_funds');
    expect(res.body.error.message).toMatch(/insufficient funds/i);

    expect(await balanceOf(app.base, from)).toBe(100_000);
    expect(await balanceOf(app.base, to)).toBe(50_000);
  });

  test('a transfer conserves the total money in wallets', async () => {
    const from = await funded(120_000);
    const to = await funded(0);
    const before = await totalWalletBalance(app.pool);

    const res = await transfer(app.base, from, to, 45_000);
    expect(res.status).toBe(201);

    const after = await totalWalletBalance(app.pool);
    expect(after).toBe(before);
    expect(await balanceOf(app.base, from)).toBe(75_000);
    expect(await balanceOf(app.base, to)).toBe(45_000);
  });

  test('a transfer to the same account is refused', async () => {
    const account = await funded(10_000);
    const res = await transfer(app.base, account, account, 1000);
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('self_transfer');
    expect(await balanceOf(app.base, account)).toBe(10_000);
  });

  test('transfers involving unknown accounts are 404', async () => {
    const account = await funded(10_000);
    const missing = '00000000-0000-4000-8000-000000000000';

    const unknownSource = await transfer(app.base, missing, account, 100);
    expect(unknownSource.status).toBe(404);
    expect(unknownSource.body.error.code).toBe('account_not_found');

    const unknownTarget = await transfer(app.base, account, 'not-a-uuid', 100);
    expect(unknownTarget.status).toBe(404);
    expect(unknownTarget.body.error.code).toBe('account_not_found');

    expect(await balanceOf(app.base, account)).toBe(10_000);
  });

  test('the internal settlement account cannot send or receive', async () => {
    const account = await funded(10_000);
    const settlement = await settlementAccountId(app.pool);

    const fromSettlement = await transfer(app.base, settlement, account, 100);
    expect(fromSettlement.status).toBe(422);
    expect(fromSettlement.body.error.code).toBe('internal_account');

    const toSettlement = await transfer(app.base, account, settlement, 100);
    expect(toSettlement.status).toBe(422);
    expect(toSettlement.body.error.code).toBe('internal_account');

    expect(await balanceOf(app.base, account)).toBe(10_000);
  });

  test('invalid transfer requests are rejected', async () => {
    const from = await funded(1000);
    const to = await funded(0);

    const cases: Array<{ name: string; body: Record<string, unknown>; status: number; code: string }> = [
      { name: 'zero', body: { fromAccountId: from, toAccountId: to, amount: 0 }, status: 422, code: 'invalid_input' },
      { name: 'negative', body: { fromAccountId: from, toAccountId: to, amount: -5 }, status: 422, code: 'invalid_input' },
      { name: 'fractional', body: { fromAccountId: from, toAccountId: to, amount: 1.5 }, status: 400, code: 'bad_request' },
      { name: 'missing a field', body: { fromAccountId: from, amount: 10 }, status: 400, code: 'bad_request' },
      {
        name: 'an unknown field',
        body: { fromAccountId: from, toAccountId: to, amount: 10, currency: 'INR' },
        status: 400,
        code: 'bad_request',
      },
    ];

    for (const testCase of cases) {
      const res = await call(app.base, 'POST', '/transfers', { body: testCase.body });
      expect(res.status, `${testCase.name}: ${res.text}`).toBe(testCase.status);
      expect(res.body.error.code, testCase.name).toBe(testCase.code);
    }

    expect(await balanceOf(app.base, from)).toBe(1000);
    expect(await balanceOf(app.base, to)).toBe(0);
  });
});
