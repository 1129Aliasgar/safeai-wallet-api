# safeai-wallet-api

A small REST API for wallets: create an account, deposit money, transfer money
between accounts, and read a balance. Every movement of money is a balanced
double-entry ledger transaction, so the accounts can never drift from the
record of what happened.

The project is deliberately small: one HTTP service, one PostgreSQL database, a
handful of files. It is not production software — see [Limitations](#limitations).

## What is implemented

Core requirements:

- Create an account (starting balance: zero).
- Deposit money into an account.
- Transfer money between two accounts.
- Read an account's balance.
- Balances can never go negative.
- Automated tests for a successful transfer and for a refused one.

Optional stretches:

- `Idempotency-Key` support for deposits and transfers (replay, conflict,
  concurrent duplicates, and atomic with the money movement).
- Concurrent-transfer tests: money is conserved, and no wallet goes negative.
- Data persists across application restarts and across container recreation.

## Stack

| Piece | Choice |
| --- | --- |
| Runtime | Node.js 24 |
| Language | TypeScript, `strict` |
| HTTP | Express 5 |
| Database | PostgreSQL 17, raw SQL through `pg` |
| Validation | Zod |
| Tests | Vitest, against a real PostgreSQL container |
| Packaging | Docker and Docker Compose |

Amounts are integer **paise** (1 INR = 100 paise) everywhere: in the database, in
the API, and in the code. There is no floating-point arithmetic on money, and no
`DECIMAL`/`NUMERIC` column either. `bigint` is used inside the application, and
`pg` is configured to return `bigint` columns as strings so the driver can never
round a value.

## Quick start

Docker Compose starts PostgreSQL, waits for it to be healthy, starts the API,
and the API applies its migrations on startup:

```bash
docker compose up --build
```

The API is then on <http://127.0.0.1:3000>. Check it:

```bash
curl -s http://127.0.0.1:3000/healthz
# {"status":"ok"}
```

Data lives in the `walletdata` named volume, so `docker compose down` keeps it
and `docker compose down -v` deletes it. The database is published on host port
**5433** so it will not collide with a Postgres already using 5432.

### Local development, without Docker for the API

```bash
docker compose up -d postgres   # just the database
npm ci
cp .env.example .env            # optional: the defaults already match
npm run dev                     # tsx watch src/main.ts
```

The defaults in `src/config.ts` match `.env.example`, so `npm run dev` works
without any environment variables as long as the Compose Postgres is running.

Production-style local run:

```bash
npm run build
npm start
```

## API

All requests and responses are JSON. All amounts are integer paise.

| Method | Path | Success |
| --- | --- | --- |
| `POST` | `/accounts` | `201` |
| `POST` | `/accounts/:accountId/deposit` | `201` |
| `POST` | `/transfers` | `201` |
| `GET` | `/accounts/:accountId/balance` | `200` |
| `GET` | `/healthz` | `200` |

`POST /accounts` takes no body. `POST` endpoints that move money accept an
optional `Idempotency-Key` header.

### Create an account

```bash
curl -s -X POST http://127.0.0.1:3000/accounts
```

```json
{"accountId":"0a1f8f2c-...","balance":0,"createdAt":"2026-12-02T19:00:00.000Z"}
```

### Deposit

```bash
curl -s -X POST http://127.0.0.1:3000/accounts/<accountId>/deposit \
  -H 'Content-Type: application/json' \
  -d '{"amount":100000}'
```

```json
{"transactionId":"...","accountId":"...","amount":100000,"balance":100000,"createdAt":"..."}
```

### Transfer

```bash
curl -s -X POST http://127.0.0.1:3000/transfers \
  -H 'Content-Type: application/json' \
  -H 'Idempotency-Key: transfer-2026-12-02-001' \
  -d '{"fromAccountId":"<a>","toAccountId":"<b>","amount":30000}'
```

```json
{"transactionId":"...","fromAccountId":"...","toAccountId":"...","amount":30000,"createdAt":"..."}
```

### Balance

```bash
curl -s http://127.0.0.1:3000/accounts/<accountId>/balance
```

```json
{"accountId":"...","balance":70000}
```

### Amount rules

- Zero, negative and fractional amounts are rejected.
- An amount above `100,000,000` paise (₹1,000,000) is rejected.
- A number beyond JavaScript's exact integer range (`2^53 - 1`) is rejected.

**Number-or-string contract:** balances and amounts are JSON numbers while they
fit in `2^53 - 1`. A larger value is returned as a decimal string instead of
silently losing digits. With the per-operation cap of 100,000,000 paise this
only matters for an account with an enormous number of deposits.

### Errors

Every error has the same shape:

```json
{
  "error": {
    "code": "insufficient_funds",
    "message": "insufficient funds: account ... has 20000 paise, ...",
    "requestId": "...",
    "fields": {"amount": "must be a positive number of paise"}
  }
}
```

`fields` is present for validation errors only. `requestId` matches the
`X-Request-Id` response header.

| Status | When |
| --- | --- |
| `400 bad_request` | Malformed JSON, unknown field, wrong type, non-integer or unsafe amount, bad idempotency key |
| `404 account_not_found` | The account does not exist (malformed IDs are treated the same way) |
| `409 idempotency_key_reused` | The key was already used for a *different* request |
| `422 invalid_input` | Zero, negative or over-limit amount (`fields` says which) |
| `422 insufficient_funds` | The source wallet does not hold enough |
| `422 self_transfer` | `fromAccountId` and `toAccountId` are the same |
| `422 internal_account` | The internal settlement account was used as a wallet |
| `500 internal` | An unexpected failure; the message is generic and the cause is logged |

## Database design

```
accounts ──< entries >── transactions
    │            │
    │            └── direction ('debit' | 'credit'), amount > 0
    └── kind ('wallet' | 'system')
```

- **accounts**: one row per wallet, plus one seeded `system` account named
  `settlement` that funds deposits. System accounts are never reachable through
  the public API.
- **transactions**: one row per movement of money (a deposit, a transfer).
- **entries**: the two (or more) sides of a transaction, each an amount debited
  from or credited to one account. `amount > 0` is enforced by a check
  constraint; the direction carries the sign.
- **account_balances**: a view deriving every balance as
  `sum(credits) - sum(debits)`, including `0` for accounts with no entries.
  Balances are never stored, so no stored number can disagree with the entries.
- **idempotency_keys**: the key, a request fingerprint, and the stored response.

Database-level guarantees:

- A deferred constraint trigger rejects any transaction whose debits and credits
  do not sum to zero, or which has no entries.
- A deferred constraint trigger rejects any commit that would leave a **wallet**
  with a negative balance. The settlement account is exempt: it carries a
  negative balance by design, because deposits debit it.
- `UPDATE`/`DELETE` on `transactions` and `entries` raise an error: the ledger is
  append-only, and a mistake is corrected with a reversing transaction.
- Foreign keys from entries to accounts and transactions; indexes on
  `entries (transaction_id)` and `entries (account_id, id)`.

## Transactions and concurrency

A transfer runs in one `READ COMMITTED` transaction:

1. Lock both account rows with `SELECT ... FOR UPDATE`, always in ascending ID
   order. A fixed lock order means two transfers over overlapping accounts can
   never deadlock.
2. Confirm both rows exist and are ordinary wallets.
3. Read the source balance **after** the locks are held, inside the same
   transaction.
4. Refuse the transfer if the balance is too small.
5. Insert the transaction row and the debit/credit entries.
6. Complete the idempotency record, if there is one.
7. Commit.

Every statement in the transaction uses the same client, never the pool, and any
failure rolls the whole thing back. Transactions that Postgres aborts with a
serialization failure (`40001`) or deadlock (`40P01`) are retried a bounded
number of times, because nothing was committed.

The concurrency guarantee comes from the lock plus the balance read under it: a
second transfer of the same money waits for the first to commit and then sees the
new balance. The deferred negative-balance trigger is defence in depth, not the
primary mechanism — a trigger that reads a derived balance is not, by itself, a
guarantee against concurrent overspending under MVCC.

Deposits lock the wallet row too, and post the opposite side to the settlement
account.

## Idempotency

`Idempotency-Key` is optional on deposits and transfers.

- Same key, same request: the original response is replayed, with
  `Idempotent-Replayed: true`.
- Same key, different request: `409 idempotency_key_reused` (the fingerprint
  covers method, path and a canonical form of the body).
- Concurrent requests with the same key: the unique key makes the second one
  wait for the first transaction, then replay its response. The money moves once.
- A failed attempt (for example `insufficient_funds`) rolls back its key row too,
  so the same key can be used again once the problem is fixed.
- Requests without the header still run, atomically; they simply cannot be
  replayed.

The key row, the ledger entries and the stored response are written in **one**
transaction. That is why there is no lease, no expiry job, no Redis and no
distributed lock: there is no window in which a key is claimed but its owner is
gone. The trade-off is that keys are kept forever, which is fine at this size.

Idempotency records live in PostgreSQL, so they survive a restart exactly like
the balances do.

## Testing

```bash
npm test
```

The tests are HTTP tests against a real Express app and a real PostgreSQL 17
database. Each test file starts its own throwaway Docker container, applies the
migrations, and removes the container afterwards — so the tests never touch a
database you care about. **Docker must be running**; without it the suite fails
with an explicit message rather than skipping.

| File | Covers |
| --- | --- |
| `tests/accounts.test.ts` | Account creation at zero, deposits, amount validation, 404s, the settlement account, error shape, health |
| `tests/transfers.test.ts` | Successful transfer, refusal, conservation, self-transfer, unknown accounts, invalid payloads |
| `tests/idempotency.test.ts` | Replay, conflict, concurrent duplicates, no header, a failed attempt not burning its key |
| `tests/concurrency.test.ts` | Two 80,000 transfers racing over 100,000; 20 affordable transfers; an over-committed account; opposite directions |
| `tests/ledger.test.ts` | Unbalanced transactions, append-only protections, rollback after a posting failure, the negative-balance trigger, settlement negativity |
| `tests/persistence.test.ts` | Balances, transaction history and idempotency keys surviving a restart; migrations being idempotent |

Other commands:

```bash
npm run typecheck   # tsc, strict, no emit
npm run build       # compile to dist/
```

## Project structure

```
src/
  app.ts                      Express app factory (no connections)
  main.ts                     startup: config, pool, migrations, listen, shutdown
  config.ts                   environment
  routes/                     endpoint wiring
  controllers/                HTTP in, HTTP out
  services/                   account + transfer rules
  repositories/               the only code that touches the ledger tables
  database/                   pool, migrations, retry
  idempotency/                key header, fingerprint, store
  middleware/                 JSON parsing, errors, request id
  validators/                 Zod schemas and amount conversion
  utils/                      money, error types
db/migrations/                the schema, applied on startup
tests/                        HTTP tests and their support code
```

## Why PostgreSQL, and why no separate transfer service

PostgreSQL is retained rather than SQLite because the concurrency strategy is
already built on `SELECT ... FOR UPDATE`, fixed lock ordering, deferred
constraint triggers and a derived-balance view. Those are exactly the tools that
make concurrent transfers correct, and SQLite would mean rewriting the strategy
instead of testing it.

A separate transfer microservice is deliberately excluded. This wallet service
can move money between two accounts in one database transaction, so a second
service would add a network hop, an eventual-consistency problem, and (for no
benefit at this size) a saga or a hold/capture dance. One service, one database,
one transaction is the simplest thing that is actually correct.

## Limitations

- **No authentication or authorization.** Any caller can read any balance and
  move money out of any wallet. This is out of scope for the assignment and is
  the main reason this is not production software.
- Deposits are created from an unlimited internal settlement account: there is no
  real funding source, no bank integration and no reconciliation.
- One currency (INR paise). No FX.
- Idempotency keys are never expired or deleted.
- No rate limiting, pagination, statements or transaction history endpoint.
- The database user is the schema owner; there is no least-privilege application
  role.
- Migrations are forward-only (`db/migrations/*.sql`, applied in name order).
- `docker compose up` publishes the database on the host as well as the API,
  which is convenient locally but not something to expose.

## One improvement with more time

Add authentication and per-wallet ownership, so a caller can only see and spend
their own wallets: an auth service issuing tokens, a `GET /accounts` listing the
caller's wallets, and an owner check in the transfer path. That is the change
that turns this from a correct ledger into something that could hold real money.

