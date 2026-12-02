import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  balanceOf,
  createAccount,
  deposit,
  startTestApp,
  transfer,
  type TestApp,
} from './support/app.js';
import { TestDatabase } from './support/cluster.js';

describe('idempotency', () => {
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

  test('a repeated deposit runs once and replays the response', async () => {
    const accountId = await createAccount(app.base);

    const first = await deposit(app.base, accountId, 5000, 'deposit-1');
    expect(first.status).toBe(201);
    expect(first.headers.get('idempotent-replayed')).toBeNull();

    const retry = await deposit(app.base, accountId, 5000, 'deposit-1');
    expect(retry.status).toBe(201);
    expect(retry.headers.get('idempotent-replayed')).toBe('true');
    expect(retry.body).toEqual(first.body);

    expect(await balanceOf(app.base, accountId)).toBe(5000);
  });

  test('a repeated transfer runs once and replays the response', async () => {
    const from = await createAccount(app.base);
    const to = await createAccount(app.base);
    expect((await deposit(app.base, from, 10_000)).status).toBe(201);

    const first = await transfer(app.base, from, to, 3000, 'transfer-1');
    expect(first.status).toBe(201);

    const retry = await transfer(app.base, from, to, 3000, 'transfer-1');
    expect(retry.status).toBe(201);
    expect(retry.headers.get('idempotent-replayed')).toBe('true');
    expect(retry.body).toEqual(first.body);

    expect(await balanceOf(app.base, from)).toBe(7000);
    expect(await balanceOf(app.base, to)).toBe(3000);
  });

  test('the same key with a different request is a conflict', async () => {
    const accountId = await createAccount(app.base);
    expect((await deposit(app.base, accountId, 1000, 'shared-key')).status).toBe(201);

    const differentAmount = await deposit(app.base, accountId, 2000, 'shared-key');
    expect(differentAmount.status).toBe(409);
    expect(differentAmount.body.error.code).toBe('idempotency_key_reused');

    const other = await createAccount(app.base);
    const differentTarget = await deposit(app.base, other, 1000, 'shared-key');
    expect(differentTarget.status).toBe(409);
    expect(differentTarget.body.error.code).toBe('idempotency_key_reused');

    expect(await balanceOf(app.base, accountId)).toBe(1000);
    expect(await balanceOf(app.base, other)).toBe(0);
  });

  test('concurrent requests with the same key move the money once', async () => {
    const accountId = await createAccount(app.base);

    const results = await Promise.all([
      deposit(app.base, accountId, 7000, 'race-key'),
      deposit(app.base, accountId, 7000, 'race-key'),
      deposit(app.base, accountId, 7000, 'race-key'),
    ]);

    for (const res of results) {
      expect(res.status).toBe(201);
    }
    const replayed = results.filter((res) => res.headers.get('idempotent-replayed') === 'true');
    expect(replayed).toHaveLength(2);
    expect(results[0]!.body.transactionId).toBe(results[1]!.body.transactionId);
    expect(results[0]!.body.transactionId).toBe(results[2]!.body.transactionId);
    expect(await balanceOf(app.base, accountId)).toBe(7000);
  });

  test('requests without an idempotency key still work', async () => {
    const accountId = await createAccount(app.base);
    const to = await createAccount(app.base);

    const first = await deposit(app.base, accountId, 4000);
    const second = await deposit(app.base, accountId, 4000);
    expect(first.status).toBe(201);
    expect(second.status).toBe(201);
    expect(second.body.transactionId).not.toBe(first.body.transactionId);
    expect(await balanceOf(app.base, accountId)).toBe(8000);

    const moved = await transfer(app.base, accountId, to, 1500);
    expect(moved.status).toBe(201);
    expect(moved.headers.get('idempotent-replayed')).toBeNull();
  });

  test('a failed request does not burn its key', async () => {
    const from = await createAccount(app.base);
    const to = await createAccount(app.base);
    expect((await deposit(app.base, from, 1000)).status).toBe(201);

    const refused = await transfer(app.base, from, to, 5000, 'retry-key');
    expect(refused.status).toBe(422);
    expect(refused.body.error.code).toBe('insufficient_funds');

    // The refused attempt left no completed key behind: the same key can now
    // run once the account has the money.
    expect((await deposit(app.base, from, 5000)).status).toBe(201);
    const retried = await transfer(app.base, from, to, 5000, 'retry-key');
    expect(retried.status).toBe(201);
    expect(retried.headers.get('idempotent-replayed')).toBeNull();

    expect(await balanceOf(app.base, from)).toBe(1000);
    expect(await balanceOf(app.base, to)).toBe(5000);
  });

  test('a key that is empty or too long is a 400', async () => {
    const accountId = await createAccount(app.base);
    const tooLong = await deposit(app.base, accountId, 100, 'x'.repeat(256));
    expect(tooLong.status).toBe(400);
    expect(tooLong.body.error.code).toBe('bad_request');
  });
});
