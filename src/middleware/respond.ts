import type { Response } from 'express';
import type { Reply } from '../idempotency/idempotency.js';

/** jsonBody is a response body: JSON plus a trailing newline, as curl shows it. */
export function jsonBody(value: unknown): string {
  return JSON.stringify(value) + '\n';
}

export function sendJSON(res: Response, status: number, value: unknown): void {
  res.status(status).type('application/json').end(jsonBody(value));
}

/** sendReply sends a (possibly stored) response, marking a replay as such. */
export function sendReply(res: Response, reply: Reply): void {
  if (reply.replayed) res.setHeader('Idempotent-Replayed', 'true');
  res.status(reply.status).type('application/json').end(reply.body);
}
