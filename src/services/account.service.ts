import type { LedgerRepository } from '../repositories/ledger.repository.js';
import { NotFoundError, RuleError } from '../utils/errors.js';
import { checkAmount } from '../utils/money.js';

export interface CreatedAccount {
  accountId: string;
  balance: bigint;
  createdAt: string;
}

export interface Balance {
  accountId: string;
  balance: bigint;
}

export interface Deposit {
  transactionId: string;
  accountId: string;
  amount: bigint;
  balance: bigint;
  createdAt: string;
}

/** requireWallet loads an account and insists that it is a customer wallet. */
export async function requireWallet(
  repo: LedgerRepository,
  id: string,
): Promise<{ id: string }> {
  const account = await repo.account(id);
  if (account === null) {
    throw new NotFoundError(`account ${id} not found`);
  }
  if (account.kind !== 'wallet') {
    throw new RuleError('internal_account', `account ${id} is an internal account, not a wallet`);
  }
  return account;
}

/** AccountService creates accounts, reads balances and funds them. */
export class AccountService {
  constructor(private readonly repo: LedgerRepository) {}

  async create(): Promise<CreatedAccount> {
    const account = await this.repo.createAccount();
    return {
      accountId: account.id,
      balance: 0n,
      createdAt: account.created_at.toISOString(),
    };
  }

  async balance(id: string): Promise<Balance> {
    const account = await requireWallet(this.repo, id);
    const balance = await this.repo.balance(account.id);
    return { accountId: account.id, balance: balance ?? 0n };
  }

  /**
   * deposit moves money from the settlement account into a wallet. Both
   * entries, and the wallet's lock, are in one transaction; the amount is
   * checked before anything is written.
   */
  async deposit(accountId: string, amount: bigint): Promise<Deposit> {
    checkAmount(amount);

    return this.repo.transaction(async (tx) => {
      const wallet = await tx.lockAccount(accountId);
      if (wallet === null) {
        throw new NotFoundError(`account ${accountId} not found`);
      }
      if (wallet.kind !== 'wallet') {
        throw new RuleError(
          'internal_account',
          `account ${accountId} is an internal account, not a wallet`,
        );
      }

      const settlement = await tx.settlementAccount();
      if (settlement === null) {
        throw new Error('the settlement account is missing: run the migrations');
      }

      const posted = await tx.postTransaction('deposit', [
        { accountId: settlement.id, direction: 'debit', amount },
        { accountId: wallet.id, direction: 'credit', amount },
      ]);
      const balance = await tx.balance(wallet.id);

      return {
        transactionId: posted.id,
        accountId: wallet.id,
        amount,
        balance: balance ?? 0n,
        createdAt: posted.created_at.toISOString(),
      };
    });
  }
}

/** accountServiceFor is a small helper for controllers that need a service. */
export function accountServiceFor(repo: LedgerRepository): AccountService {
  return new AccountService(repo);
}
