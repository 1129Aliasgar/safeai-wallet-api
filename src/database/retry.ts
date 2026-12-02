import { randomInt } from 'node:crypto';

/** maxAttempts is how many times a transaction is tried before giving up. */
const MAX_ATTEMPTS = 5;

/**
 * retryable reports whether Postgres aborted a transaction only because it
 * collided with a concurrent one, so nothing happened and it can be re-run:
 * 40001 is a serialization failure, 40P01 a deadlock.
 */
export function retryable(err: unknown): boolean {
  let current: unknown = err;
  for (let depth = 0; current != null && depth < 8; depth++) {
    const code = (current as { code?: unknown }).code;
    if (code === '40001' || code === '40P01') return true;
    current = (current as { cause?: unknown }).cause;
  }
  return false;
}

/**
 * withRetry runs fn, which must perform one whole database transaction, again
 * after a retryable failure, with full jitter between attempts.
 */
export async function withRetry<T>(fn: () => Promise<T>): Promise<T> {
  let backoff = 10;
  for (let attempt = 1; ; attempt++) {
    try {
      return await fn();
    } catch (err) {
      if (!retryable(err) || attempt >= MAX_ATTEMPTS) throw err;
      await new Promise((resolve) => setTimeout(resolve, randomInt(0, Math.max(1, backoff))));
      backoff *= 2;
    }
  }
}
