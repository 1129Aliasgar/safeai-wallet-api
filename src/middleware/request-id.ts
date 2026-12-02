import { randomUUID } from 'node:crypto';
import type { RequestHandler } from 'express';

/** requestId gives every request an ID, echoed in the header and in errors. */
export function requestId(): RequestHandler {
  return (_req, res, next) => {
    const id = randomUUID();
    res.locals['requestId'] = id;
    res.setHeader('X-Request-Id', id);
    next();
  };
}
