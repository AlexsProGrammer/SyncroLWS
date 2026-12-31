/** Error handling shared by the Express and tRPC entry points. */
import { TRPCError } from '@trpc/server';
import type { NextFunction, Request, RequestHandler, Response } from 'express';

/** Express 4 ignores rejected promises; pass them to the error handler. */
export function asyncHandler(
  handler: (req: Request, res: Response, next: NextFunction) => Promise<unknown>,
): RequestHandler {
  return (req, res, next) => {
    handler(req, res, next).catch(next);
  };
}

const NETWORK_ERRORS = new Set([
  'ECONNREFUSED',
  'ECONNRESET',
  'ENOTFOUND',
  'EAI_AGAIN',
  'ETIMEDOUT',
  'EHOSTUNREACH',
]);

/** True when the database or the file storage cannot be reached. */
export function isUnavailable(error: unknown): boolean {
  let current = error as { code?: unknown; message?: unknown; cause?: unknown } | undefined;
  for (let depth = 0; current && depth < 5; depth += 1) {
    const code = typeof current.code === 'string' ? current.code : '';
    // Postgres classes 08 (connection) and 57P (shutdown, not yet ready).
    if (NETWORK_ERRORS.has(code) || /^(08|57P)/.test(code)) return true;
    if (typeof current.message === 'string' && /Connection terminated|timeout exceeded when trying to connect/i.test(current.message)) {
      return true;
    }
    current = current.cause as typeof current;
  }
  return false;
}

const TRPC_STATUS: Partial<Record<TRPCError['code'], number>> = {
  BAD_REQUEST: 400,
  UNAUTHORIZED: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  CONFLICT: 409,
  PAYLOAD_TOO_LARGE: 413,
  TOO_MANY_REQUESTS: 429,
};

/** Last Express handler. Never sends internal details. */
export function errorHandler(
  err: unknown,
  _req: Request,
  res: Response,
  next: NextFunction,
): void {
  if (res.headersSent) return next(err);
  if (err instanceof TRPCError && TRPC_STATUS[err.code]) {
    res.status(TRPC_STATUS[err.code]!).json({ error: err.message });
    return;
  }
  // body-parser and multer describe client mistakes.
  const { status, name, code } = err as { status?: number; name?: string; code?: string };
  if (name === 'MulterError') {
    res.status(code === 'LIMIT_FILE_SIZE' ? 413 : 400).json({ error: 'Invalid upload.' });
    return;
  }
  if (name === 'ZodError') {
    res.status(400).json({ error: 'Invalid request.' });
    return;
  }
  if (typeof status === 'number' && status >= 400 && status < 500) {
    res.status(status).json({ error: 'Invalid request.' });
    return;
  }
  console.error('[backend] request failed:', err);
  if (isUnavailable(err)) {
    res.status(503).json({ error: 'Service temporarily unavailable.' });
    return;
  }
  res.status(500).json({ error: 'Internal server error.' });
}
