import type { RequestHandler } from 'express';
import { IdempotencyStore, readIdempotencyKey, requestFingerprint } from '../idempotency/store.js';
import { readJSONBody, parseBody } from '../middleware/json.js';
import { jsonBody, sendReply } from '../middleware/respond.js';
import type { LedgerRepository } from '../repositories/ledger.repository.js';
import { transferServiceFor } from '../services/transfer.service.js';
import { integerAmount, transferFields, transferSchema } from '../validators/requests.js';
import { toJSON } from '../utils/money.js';

/** TransferController serves transfers between two wallets. */
export class TransferController {
  private readonly idempotency: IdempotencyStore;

  constructor(repo: LedgerRepository) {
    this.idempotency = new IdempotencyStore(repo);
  }

  /** POST /transfers */
  transfer: RequestHandler = async (req, res) => {
    const body = await readJSONBody(req);
    const input = parseBody(body, transferSchema, transferFields);
    const amount = integerAmount(input.amount);

    const reply = await this.idempotency.run(
      readIdempotencyKey(req),
      requestFingerprint(req, input),
      async (repo) => {
        const transfer = await transferServiceFor(repo).transfer(
          input.fromAccountId,
          input.toAccountId,
          amount,
        );
        return {
          status: 201,
          body: jsonBody({
            transactionId: transfer.transactionId,
            fromAccountId: transfer.fromAccountId,
            toAccountId: transfer.toAccountId,
            amount: toJSON(transfer.amount),
            createdAt: transfer.createdAt,
          }),
        };
      },
    );
    sendReply(res, reply);
  };
}
