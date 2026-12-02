import type { ErrorRequestHandler, RequestHandler } from 'express';
import { RequestError, ValidationError } from '../utils/errors.js';
import { sendJSON } from './respond.js';

interface ErrorDetail {
  code: string;
  message: string;
  requestId?: string;
  fields?: Record<string, string>;
}

/** notFoundHandler answers routes that do not exist with our JSON error shape. */
export function notFoundHandler(): RequestHandler {
  return (req, res) => {
    sendJSON(res, 404, {
      error: {
        code: 'not_found',
        message: `route ${req.method} ${req.path} not found`,
        requestId: res.locals['requestId'],
      },
    });
  };
}

/**
 * errorHandler turns every thrown error into our JSON error shape. Client
 * errors keep their message; a 500 is logged and reported generically, so no
 * internal detail reaches the client.
 */
export function errorHandler(): ErrorRequestHandler {
  return (err: unknown, _req, res, _next) => {
    if (res.headersSent) return;

    const requestId = res.locals['requestId'] as string | undefined;
    const detail: ErrorDetail = { code: 'internal', message: 'internal server error' };

    if (err instanceof RequestError) {
      detail.code = err.code;
      detail.message = err.message;
    } else if (err instanceof ValidationError) {
      detail.code = 'invalid_input';
      detail.message = err.message;
      detail.fields = err.fields;
    } else {
      console.error('unhandled request error:', err);
    }

    sendJSON(res, statusOf(err), {
      error: { ...detail, ...(requestId ? { requestId } : {}) },
    });
  };
}

function statusOf(err: unknown): number {
  if (err instanceof RequestError) return err.status;
  if (err instanceof ValidationError) return 422;
  return 500;
}
