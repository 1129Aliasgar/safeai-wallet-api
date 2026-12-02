import type { RequestHandler } from 'express';
import { accountServiceFor } from '../services/account.service.js';
import { IdempotencyStore, readIdempotencyKey, requestFingerprint } from '../idempotency/store.js';
import { readJSONBody, parseBody } from '../middleware/json.js';
import { jsonBody, sendJSON, sendReply } from '../middleware/respond.js';
import type { LedgerRepository } from '../repositories/ledger.repository.js';
import { depositFields, depositSchema, integerAmount } from '../validators/requests.js';
import { toJSON } from '../utils/money.js';

/** AccountController serves accounts, balances and deposits. */
export class AccountController {
  private readonly idempotency: IdempotencyStore;

  constructor(private readonly repo: LedgerRepository) {
    this.idempotency = new IdempotencyStore(repo);
  }

  /** POST /accounts */
  create: RequestHandler = async (_req, res) => {
    const account = await accountServiceFor(this.repo).create();
    sendJSON(res, 201, {
      accountId: account.accountId,
      balance: toJSON(account.balance),
      createdAt: account.createdAt,
    });
  };

  /** GET /accounts/:accountId/balance */
  balance: RequestHandler<{ accountId: string }> = async (req, res) => {
    const balance = await accountServiceFor(this.repo).balance(req.params.accountId);
    sendJSON(res, 200, {
      accountId: balance.accountId,
      balance: toJSON(balance.balance),
    });
  };

  /** POST /accounts/:accountId/deposit */
  deposit: RequestHandler<{ accountId: string }> = async (req, res) => {
    const accountId = req.params.accountId;
    const body = await readJSONBody(req);
    const input = parseBody(body, depositSchema, depositFields);
    const amount = integerAmount(input.amount);

    const reply = await this.idempotency.run(
      readIdempotencyKey(req),
      requestFingerprint(req, input),
      async (repo) => {
        const deposit = await accountServiceFor(repo).deposit(accountId, amount);
        return {
          status: 201,
          body: jsonBody({
            transactionId: deposit.transactionId,
            accountId: deposit.accountId,
            amount: toJSON(deposit.amount),
            balance: toJSON(deposit.balance),
            createdAt: deposit.createdAt,
          }),
        };
      },
    );
    sendReply(res, reply);
  };
}
