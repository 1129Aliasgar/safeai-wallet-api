import { once } from 'node:events';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type pg from 'pg';
import { createApp } from '../../src/app.js';
import { createPool } from '../../src/database/pool.js';
import { LedgerRepository } from '../../src/repositories/ledger.repository.js';
import type { TestDatabase } from './cluster.js';

export interface TestApp {
  /** http://127.0.0.1:<ephemeral port> */
  base: string;
  pool: pg.Pool;
  server: Server;
  close(): Promise<void>;
}

/** startTestApp mounts the real Express app on an ephemeral port. */
export async function startTestApp(database: TestDatabase): Promise<TestApp> {
  const pool = createPool(database.url, 10);
  const app = createApp({ repo: new LedgerRepository(pool), pool });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;

  return {
    base: `http://127.0.0.1:${port}`,
    pool,
    server,
    async close() {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await pool.end();
    },
  };
}

export interface ApiResponse {
  status: number;
  headers: Headers;
  text: string;
  body: any;
}

export interface CallOptions {
  body?: unknown;
  rawBody?: string;
  key?: string;
}

/** call makes one real HTTP request against the running app. */
export async function call(
  base: string,
  method: string,
  path: string,
  options: CallOptions = {},
): Promise<ApiResponse> {
  const headers: Record<string, string> = {};
  let payload: string | undefined;
  if (options.rawBody !== undefined) {
    payload = options.rawBody;
    headers['Content-Type'] = 'application/json';
  } else if (options.body !== undefined) {
    payload = JSON.stringify(options.body);
    headers['Content-Type'] = 'application/json';
  }
  if (options.key !== undefined) headers['Idempotency-Key'] = options.key;

  const res = await fetch(base + path, {
    method,
    headers,
    ...(payload === undefined ? {} : { body: payload }),
  });
  const text = await res.text();
  let body: unknown = null;
  if (text !== '') {
    try {
      body = JSON.parse(text);
    } catch {
      body = text;
    }
  }
  return { status: res.status, headers: res.headers, text, body };
}

export async function createAccount(base: string): Promise<string> {
  const res = await call(base, 'POST', '/accounts');
  if (res.status !== 201) {
    throw new Error(`create account: ${res.status} ${res.text}`);
  }
  return res.body.accountId as string;
}

export async function deposit(
  base: string,
  accountId: string,
  amount: number,
  key?: string,
): Promise<ApiResponse> {
  return call(base, 'POST', `/accounts/${accountId}/deposit`, positionBody({ amount }, key));
}

export async function transfer(
  base: string,
  fromAccountId: string,
  toAccountId: string,
  amount: number,
  key?: string,
): Promise<ApiResponse> {
  return call(
    base,
    'POST',
    '/transfers',
    positionBody({ fromAccountId, toAccountId, amount }, key),
  );
}

function positionBody(body: unknown, key?: string): CallOptions {
  return key === undefined ? { body } : { body, key };
}

export async function balanceOf(base: string, accountId: string): Promise<number | string> {
  const res = await call(base, 'GET', `/accounts/${accountId}/balance`);
  if (res.status !== 200) {
    throw new Error(`balance: ${res.status} ${res.text}`);
  }
  return res.body.balance as number | string;
}

/** totalWalletBalance is every customer wallet's money, in paise. */
export async function totalWalletBalance(pool: pg.Pool): Promise<bigint> {
  const { rows } = await pool.query<{ total: string }>(
    `SELECT coalesce(sum(balance), 0)::text AS total
     FROM account_balances WHERE kind = 'wallet'`,
  );
  return BigInt(rows[0]?.total ?? '0');
}

export async function settlementAccountId(pool: pg.Pool): Promise<string> {
  const { rows } = await pool.query<{ id: string }>(
    `SELECT id FROM accounts WHERE kind = 'system' AND name = 'settlement'`,
  );
  if (!rows[0]) throw new Error('the settlement account is missing');
  return rows[0].id;
}

/** walletBalances reads every wallet's balance directly, for invariant checks. */
export async function walletBalances(pool: pg.Pool): Promise<string[]> {
  const { rows } = await pool.query<{ balance: string }>(
    `SELECT balance::text FROM account_balances WHERE kind = 'wallet'`,
  );
  return rows.map((row) => row.balance);
}
