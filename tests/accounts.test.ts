import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  balanceOf,
  call,
  createAccount,
  deposit,
  settlementAccountId,
  startTestApp,
  type TestApp,
} from './support/app.js';
import { TestDatabase } from './support/cluster.js';

describe('accounts and deposits', () => {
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

  test('a new account starts with a zero balance', async () => {
    const created = await call(app.base, 'POST', '/accounts');
    expect(created.status).toBe(201);
    expect(created.body.balance).toBe(0);
    expect(typeof created.body.accountId).toBe('string');
    expect(typeof created.body.createdAt).toBe('string');

    const balance = await call(app.base, 'GET', `/accounts/${created.body.accountId}/balance`);
    expect(balance.status).toBe(200);
    expect(balance.body).toEqual({ accountId: created.body.accountId, balance: 0 });
  });

  test('a deposit increases the balance', async () => {
    const accountId = await createAccount(app.base);

    const deposited = await deposit(app.base, accountId, 5000);
    expect(deposited.status).toBe(201);
    expect(deposited.body.accountId).toBe(accountId);
    expect(deposited.body.amount).toBe(5000);
    expect(deposited.body.balance).toBe(5000);
    expect(typeof deposited.body.transactionId).toBe('string');

    expect(await balanceOf(app.base, accountId)).toBe(5000);

    const second = await deposit(app.base, accountId, 2500);
    expect(second.status).toBe(201);
    expect(second.body.balance).toBe(7500);
    expect(await balanceOf(app.base, accountId)).toBe(7500);
  });

  test('invalid amounts are rejected without moving money', async () => {
    const accountId = await createAccount(app.base);
    const cases: Array<{
      name: string;
      options: { body?: unknown; rawBody?: string };
      status: number;
      code: string;
    }> = [
      { name: 'zero', options: { body: { amount: 0 } }, status: 422, code: 'invalid_input' },
      { name: 'negative', options: { body: { amount: -1 } }, status: 422, code: 'invalid_input' },
      {
        name: 'over the per-operation cap',
        options: { body: { amount: 100_000_001 } },
        status: 422,
        code: 'invalid_input',
      },
      { name: 'fractional', options: { body: { amount: 10.5 } }, status: 400, code: 'bad_request' },
      {
        name: 'beyond the exact integer range',
        options: { rawBody: '{"amount":1e300}' },
        status: 400,
        code: 'bad_request',
      },
      {
        name: 'a string',
        options: { body: { amount: '100' } },
        status: 400,
        code: 'bad_request',
      },
      { name: 'missing', options: { body: {} }, status: 400, code: 'bad_request' },
      {
        name: 'an unknown field',
        options: { body: { amount: 100, currency: 'INR' } },
        status: 400,
        code: 'bad_request',
      },
      { name: 'malformed JSON', options: { rawBody: '{"amount":' }, status: 400, code: 'bad_request' },
      { name: 'an empty body', options: { rawBody: '' }, status: 400, code: 'bad_request' },
    ];

    for (const testCase of cases) {
      const res = await call(
        app.base,
        'POST',
        `/accounts/${accountId}/deposit`,
        testCase.options,
      );
      expect(res.status, `${testCase.name}: ${res.text}`).toBe(testCase.status);
      expect(res.body.error.code, testCase.name).toBe(testCase.code);
    }

    expect(await balanceOf(app.base, accountId)).toBe(0);
  });

  test('unknown and malformed account ids are 404', async () => {
    for (const id of ['00000000-0000-4000-8000-000000000000', 'not-a-uuid']) {
      const balance = await call(app.base, 'GET', `/accounts/${id}/balance`);
      expect(balance.status).toBe(404);
      expect(balance.body.error.code).toBe('account_not_found');

      const deposited = await deposit(app.base, id, 100);
      expect(deposited.status).toBe(404);
      expect(deposited.body.error.code).toBe('account_not_found');
    }
  });

  test('the internal settlement account cannot be used as a wallet', async () => {
    const settlement = await settlementAccountId(app.pool);

    const balance = await call(app.base, 'GET', `/accounts/${settlement}/balance`);
    expect(balance.status).toBe(422);
    expect(balance.body.error.code).toBe('internal_account');

    const deposited = await deposit(app.base, settlement, 100);
    expect(deposited.status).toBe(422);
    expect(deposited.body.error.code).toBe('internal_account');
  });

  test('errors carry a request id and a JSON content type', async () => {
    const res = await call(app.base, 'GET', '/accounts/nope/balance');
    expect(res.status).toBe(404);
    expect(res.headers.get('content-type')).toContain('application/json');
    expect(res.headers.get('x-request-id')).toBe(res.body.error.requestId);
  });

  test('healthz reports a reachable database', async () => {
    const res = await call(app.base, 'GET', '/healthz');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'ok' });
  });

  test('an unknown route is a JSON 404', async () => {
    const res = await call(app.base, 'GET', '/nope');
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('not_found');
  });
});
