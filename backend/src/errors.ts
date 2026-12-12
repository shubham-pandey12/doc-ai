import type { NextFunction, Request, Response } from 'express';
import { logger } from './logger.js';

/**
 * Central error handler. A client error (4xx, e.g. a file over the size limit) keeps its message;
 * a server error never shows its exception text, which can hold file paths, SQL or provider
 * details. The log carries the status and error type only, never the message (it may quote a
 * document).
 */
export function errorHandler(err: unknown, _req: Request, res: Response, _next: NextFunction): void {
  const raw = (err as { status?: unknown; statusCode?: unknown })?.status ?? (err as { statusCode?: unknown })?.statusCode;
  const status = typeof raw === 'number' && raw >= 400 && raw < 600 ? raw : 500;
  if (status >= 500) {
    logger.error('error', `${status} ${err instanceof Error ? err.name : typeof err}`);
    res.status(status).json({ error: 'Something went wrong on the server. Please try again.' });
    return;
  }
  res.status(status).json({ error: err instanceof Error ? err.message : 'Request failed' });
}
