import type { AccountRow, LedgerRepository } from '../repositories/ledger.repository.js';
import { isUuid } from '../repositories/ledger.repository.js';
import { NotFoundError, RuleError } from '../utils/errors.js';
import { checkAmount } from '../utils/money.js';

export interface Transfer {
  transactionId: string;
  fromAccountId: string;
  toAccountId: string;
  amount: bigint;
  createdAt: string;
}

function accountNotFound(id: string): NotFoundError {
  return new NotFoundError(`account ${id} not found`);
}

function requireOrdinary(account: AccountRow): AccountRow {
  if (account.kind !== 'wallet') {
    throw new RuleError(
      'internal_account',
      `account ${account.id} is an internal account, not a wallet`,
    );
  }
  return account;
}

/** TransferService moves money between two wallets. */
export class TransferService {
  constructor(private readonly repo: LedgerRepository) {}

  /**
   * transfer debits one wallet and credits another, atomically.
   *
   * Both account rows are locked first, in ascending ID order, so two transfers
   * touching the same pair can never deadlock. The source balance is read
   * after the locks are held, so a concurrent transfer that already took the
   * money is visible before we decide there are enough funds. The lock is held
   * until COMMIT, which is what makes the check safe under concurrency; the
   * deferred database trigger is only a second line of defence.
   */
  async transfer(fromId: string, toId: string, amount: bigint): Promise<Transfer> {
    checkAmount(amount);
    if (!isUuid(fromId)) throw accountNotFound(fromId);
    if (!isUuid(toId)) throw accountNotFound(toId);
    if (fromId === toId) {
      throw new RuleError('self_transfer', 'fromAccountId and toAccountId must be different accounts');
    }

    return this.repo.transaction(async (tx) => {
      const locked = new Map<string, AccountRow>();
      for (const id of [fromId, toId].sort()) {
        const account = await tx.lockAccount(id);
        if (account === null) throw accountNotFound(id);
        locked.set(id, account);
      }
      const from = requireOrdinary(locked.get(fromId)!);
      requireOrdinary(locked.get(toId)!);

      const balance = await tx.balance(from.id);
      if (balance === null) throw accountNotFound(from.id);
      if (balance < amount) {
        throw new RuleError(
          'insufficient_funds',
          `insufficient funds: account ${from.id} has ${balance} paise, which is not enough to transfer ${amount}`,
        );
      }

      const posted = await tx.postTransaction('transfer', [
        { accountId: from.id, direction: 'debit', amount },
        { accountId: toId, direction: 'credit', amount },
      ]);

      return {
        transactionId: posted.id,
        fromAccountId: from.id,
        toAccountId: toId,
        amount,
        createdAt: posted.created_at.toISOString(),
      };
    });
  }
}

export function transferServiceFor(repo: LedgerRepository): TransferService {
  return new TransferService(repo);
}
