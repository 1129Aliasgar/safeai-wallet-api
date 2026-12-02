import type { LedgerRepository } from '../repositories/ledger.repository.js';
import { readIdempotencyKey, requestFingerprint } from './idempotency.js';
import type { Reply, StoredResponse } from './idempotency.js';

/**
 * IdempotencyStore runs a money-moving operation at most once per key.
 *
 * The key's row, the ledger entries and the stored response all commit in one
 * transaction. A retry therefore either finds the key completed (and replays
 * the stored response) or finds no key at all, because the failed attempt took
 * its claim down with it. No lease, no expiry job, no second store.
 */
export class IdempotencyStore {
  constructor(private readonly repo: LedgerRepository) {}

  async run(
    key: string | undefined,
    fingerprint: Buffer,
    work: (repo: LedgerRepository) => Promise<StoredResponse>,
  ): Promise<Reply> {
    // No header: the work still runs atomically, it just cannot be replayed.
    if (key === undefined) {
      const response = await this.repo.transaction(work);
      return { ...response, replayed: false };
    }

    return this.repo.transaction(async (tx) => {
      const stored = await tx.claimIdempotencyKey(key, fingerprint);
      if (stored !== null) {
        return { ...stored, replayed: true };
      }
      const response = await work(tx);
      await tx.completeIdempotencyKey(key, response);
      return { ...response, replayed: false };
    });
  }
}

export { requestFingerprint, readIdempotencyKey };
