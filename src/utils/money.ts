import { ValidationError } from './errors.js';

/**
 * The largest single deposit or transfer, in paise: 100,000,000 paise is
 * ₹1,000,000. This is the same per-operation cap the original project used.
 */
export const MAX_AMOUNT = 100_000_000n;

/** The largest integer a JavaScript number holds exactly: 2^53 - 1. */
const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER);

/** checkAmount throws a 422 unless amount is a positive, in-range amount. */
export function checkAmount(amount: bigint): void {
  const problems = new ValidationError();
  if (amount <= 0n) {
    problems.add('amount', 'must be a positive number of paise');
  } else if (amount > MAX_AMOUNT) {
    problems.add('amount', `must be at most ${MAX_AMOUNT} paise`);
  }
  if (!problems.empty) throw problems;
}

/**
 * toJSON renders an amount for a JSON response. Values a JSON parser can hold
 * exactly (|value| <= 2^53 - 1) are numbers; larger values are decimal strings,
 * because JSON numbers beyond that range silently lose digits.
 */
export function toJSON(amount: bigint): number | string {
  if (amount <= MAX_SAFE && amount >= -MAX_SAFE) return Number(amount);
  return amount.toString();
}

/** toBigInt reads a bigint column the pg driver returns as text. */
export function toBigInt(value: string | number | bigint): bigint {
  if (typeof value === 'bigint') return value;
  if (typeof value === 'number') {
    if (!Number.isInteger(value) || !Number.isSafeInteger(value)) {
      throw new RangeError(`not a safe integer: ${value}`);
    }
    return BigInt(value);
  }
  if (!/^-?\d+$/.test(value)) {
    throw new TypeError(`not a whole number: ${value}`);
  }
  return BigInt(value);
}
