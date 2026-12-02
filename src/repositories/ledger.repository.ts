import type pg from 'pg';
import { withRetry } from '../database/retry.js';
import type { StoredResponse } from '../idempotency/idempotency.js';
import { ConflictError } from '../utils/errors.js';

export type AccountKind = 'wallet' | 'system';
export type Direction = 'debit' | 'credit';

export interface AccountRow {
  id: string;
  kind: AccountKind;
  name: string | null;
  created_at: Date;
}

export interface PostedTransaction {
  id: string;
  created_at: Date;
}

export interface Posting {
  accountId: string;
  direction: Direction;
  amount: bigint;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** isUuid reports whether value can be an account ID at all. */
export function isUuid(value: string): boolean {
  return UUID.test(value);
}

/**
 * LedgerRepository is the only code that touches the ledger tables. It owns
 * transactions, and every statement in a transaction goes through the same
 * client, never through the pool.
 */
export class LedgerRepository {
  constructor(
    private readonly pool: pg.Pool,
    private readonly client: pg.PoolClient | null = null,
  ) {}

  private get db(): pg.Pool | pg.PoolClient {
    return this.client ?? this.pool;
  }

  /** withClient binds a repository to a transaction's client. */
  withClient(client: pg.PoolClient): LedgerRepository {
    return new LedgerRepository(this.pool, client);
  }

  /**
   * transaction runs fn inside one database transaction, retrying it whole
   * after a serialization failure or deadlock. A nested call joins the
   * transaction already in progress instead of opening a second one.
   */
  async transaction<T>(fn: (repo: LedgerRepository) => Promise<T>): Promise<T> {
    if (this.client) return fn(this);

    return withRetry(async () => {
      const client = await this.pool.connect();
      try {
        await client.query('BEGIN ISOLATION LEVEL READ COMMITTED');
        const result = await fn(this.withClient(client));
        // The ledger's deferred constraints are checked here.
        await client.query('COMMIT');
        return result;
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
      } finally {
        client.release();
      }
    });
  }

  async createAccount(): Promise<AccountRow> {
    const { rows } = await this.db.query<AccountRow>(
      `INSERT INTO accounts (kind) VALUES ('wallet')
       RETURNING id, kind, name, created_at`,
    );
    return rows[0]!;
  }

  async account(id: string): Promise<AccountRow | null> {
    if (!isUuid(id)) return null;
    const { rows } = await this.db.query<AccountRow>(
      'SELECT id, kind, name, created_at FROM accounts WHERE id = $1',
      [id],
    );
    return rows[0] ?? null;
  }

  /**
   * lockAccount locks the account row until the transaction ends, and returns
   * it. Anyone else locking the same row waits for this transaction.
   */
  async lockAccount(id: string): Promise<AccountRow | null> {
    if (!isUuid(id)) return null;
    const { rows } = await this.db.query<AccountRow>(
      'SELECT id, kind, name, created_at FROM accounts WHERE id = $1 FOR UPDATE',
      [id],
    );
    return rows[0] ?? null;
  }

  async settlementAccount(): Promise<AccountRow | null> {
    const { rows } = await this.db.query<AccountRow>(
      `SELECT id, kind, name, created_at FROM accounts
       WHERE kind = 'system' AND name = 'settlement'`,
    );
    return rows[0] ?? null;
  }

  /** balance is the derived balance, read inside the caller's transaction. */
  async balance(id: string): Promise<bigint | null> {
    if (!isUuid(id)) return null;
    const { rows } = await this.db.query<{ balance: string }>(
      'SELECT balance FROM account_balances WHERE account_id = $1',
      [id],
    );
    const row = rows[0];
    return row === undefined ? null : BigInt(row.balance);
  }

  /** postTransaction records a transaction and all of its entries. */
  async postTransaction(description: string, postings: Posting[]): Promise<PostedTransaction> {
    const { rows } = await this.db.query<PostedTransaction>(
      'INSERT INTO transactions (description) VALUES ($1) RETURNING id, created_at',
      [description],
    );
    const transaction = rows[0]!;
    for (const posting of postings) {
      await this.db.query(
        `INSERT INTO entries (transaction_id, account_id, direction, amount)
         VALUES ($1, $2, $3, $4)`,
        [transaction.id, posting.accountId, posting.direction, posting.amount.toString()],
      );
    }
    return transaction;
  }

  /**
   * claimIdempotencyKey inserts the key for this transaction. It returns null
   * when the key is ours, or the stored response when the key already completed
   * in an earlier request. A concurrent request with the same key blocks here
   * until the first transaction commits, then sees its completed row.
   */
  async claimIdempotencyKey(key: string, fingerprint: Buffer): Promise<StoredResponse | null> {
    const inserted = await this.db.query(
      `INSERT INTO idempotency_keys (key, fingerprint) VALUES ($1, $2)
       ON CONFLICT (key) DO NOTHING`,
      [key, fingerprint],
    );
    if (inserted.rowCount === 1) return null;

    const { rows } = await this.db.query<{
      fingerprint: Buffer;
      status: string;
      response_code: number | null;
      response_body: Buffer | null;
    }>(
      `SELECT fingerprint, status, response_code, response_body
       FROM idempotency_keys WHERE key = $1 FOR UPDATE`,
      [key],
    );
    const row = rows[0];
    if (row === undefined) {
      throw new Error(`idempotency key ${key} vanished while claiming it`);
    }
    if (!row.fingerprint.equals(fingerprint)) {
      throw new ConflictError(
        'idempotency_key_reused',
        'this Idempotency-Key was already used for a different request',
      );
    }
    if (row.status === 'completed' && row.response_code !== null && row.response_body !== null) {
      return { status: row.response_code, body: row.response_body.toString('utf8') };
    }
    // A committed but unfinished key cannot happen with this design: the claim
    // and the financial work share one transaction. Say so rather than guess.
    throw new ConflictError(
      'request_in_progress',
      'a request with this Idempotency-Key is still in progress, retry later',
    );
  }

  /** completeIdempotencyKey stores the response, in the money's transaction. */
  async completeIdempotencyKey(key: string, response: StoredResponse): Promise<void> {
    await this.db.query(
      `UPDATE idempotency_keys
       SET status = 'completed', response_code = $2, response_body = $3, completed_at = now()
       WHERE key = $1`,
      [key, response.status, Buffer.from(response.body, 'utf8')],
    );
  }
}
