import { createHash } from 'node:crypto';
import type { Request } from 'express';
import { RequestError } from '../utils/errors.js';

/** The header a client repeats to make a money-moving request retry-safe. */
export const IDEMPOTENCY_HEADER = 'idempotency-key';

/** A stored response, as the first request produced it. */
export interface StoredResponse {
  status: number;
  body: string;
}

/** A response, and whether it came from storage rather than running again. */
export interface Reply extends StoredResponse {
  replayed: boolean;
}

/**
 * readIdempotencyKey returns the key, or undefined when the header is absent.
 * The header is optional: without it the request still runs, once.
 */
export function readIdempotencyKey(req: Request): string | undefined {
  const raw = req.header(IDEMPOTENCY_HEADER);
  if (raw === undefined) return undefined;
  const key = raw.trim();
  if (key.length === 0 || key.length > 255) {
    throw new RequestError(
      400,
      'bad_request',
      'Idempotency-Key must be 1 to 255 characters',
    );
  }
  return key;
}

/**
 * requestFingerprint identifies the request a key was used for: the method, the
 * path, and a canonical form of the body, so field order and whitespace do not
 * matter but any change of value does.
 */
export function requestFingerprint(req: Request, body: unknown): Buffer {
  return createHash('sha256')
    .update(`${req.method} ${req.path}\n`)
    .update(canonical(body))
    .digest();
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(canonical).join(',')}]`;
  }
  if (value !== null && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record).sort();
    return `{${keys.map((key) => `${JSON.stringify(key)}:${canonical(record[key])}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}
