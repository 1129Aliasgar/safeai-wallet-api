import type { Request } from 'express';
import type { ZodTypeAny, output } from 'zod';
import { badRequest, RequestError } from '../utils/errors.js';

/** maxBodyBytes caps request bodies at 1 MiB. */
export const MAX_BODY_BYTES = 1 << 20;

/**
 * readJSONBody reads and parses one JSON object from the request. Empty,
 * malformed or non-object bodies are 400s.
 */
export async function readJSONBody(req: Request): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string);
    size += buf.length;
    if (size > MAX_BODY_BYTES) {
      req.resume();
      throw new RequestError(413, 'body_too_large', `body must be at most ${MAX_BODY_BYTES} bytes`);
    }
    chunks.push(buf);
  }

  const text = Buffer.concat(chunks).toString('utf8');
  if (text.trim() === '') {
    throw badRequest('body must not be empty');
  }

  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw badRequest('body must be valid JSON');
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw badRequest('body must be a JSON object');
  }
  return value as Record<string, unknown>;
}

/**
 * parseBody rejects fields the endpoint does not accept, then validates the
 * body with schema. Both are client errors (400), not business rules.
 */
export function parseBody<T extends ZodTypeAny>(
  body: Record<string, unknown>,
  schema: T,
  fields: readonly string[],
): output<T> {
  for (const key of Object.keys(body)) {
    if (!fields.includes(key)) {
      throw badRequest(`unknown field "${key}"`);
    }
  }

  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    if (!issue) throw badRequest('body must be a JSON object');
    const field = issue.path.map(String).join('.');
    const detail = issue as { expected?: string; received?: string };
    if (issue.code === 'invalid_type') {
      if (detail.received === 'undefined') {
        throw badRequest(`field "${field}" is required`);
      }
      const expected = detail.expected === 'number' ? 'int64' : (detail.expected ?? 'value');
      throw badRequest(`field "${field}" must be of type ${expected}`);
    }
    throw badRequest(`${field}: ${issue.message}`);
  }
  return parsed.data;
}
