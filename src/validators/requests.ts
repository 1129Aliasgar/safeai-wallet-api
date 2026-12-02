import { z } from 'zod';
import { badRequest } from '../utils/errors.js';

// Requests carry whole paise only. A fraction is a malformed request (400), not
// a business rule (422); zero, negative and out-of-range amounts are rules.
export const depositSchema = z.object({
  amount: z.number(),
});

export const transferSchema = z.object({
  fromAccountId: z.string(),
  toAccountId: z.string(),
  amount: z.number(),
});

export const depositFields = ['amount'] as const;
export const transferFields = ['fromAccountId', 'toAccountId', 'amount'] as const;

/**
 * integerAmount turns a decoded JSON number into exact money. Numbers that are
 * fractional or beyond 2^53 - 1 cannot be trusted as paise, so they are 400s.
 */
export function integerAmount(value: number): bigint {
  if (!Number.isInteger(value)) {
    throw badRequest('field "amount" must be a whole number of paise');
  }
  if (!Number.isSafeInteger(value)) {
    throw badRequest('field "amount" must be at most 9007199254740991 paise');
  }
  return BigInt(value);
}
