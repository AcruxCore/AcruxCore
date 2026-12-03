import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { UploadBusyError } from '../../shared/errors';

/** Default for `UPLOAD_MAX_IN_FLIGHT`. */
const DEFAULT_MAX_IN_FLIGHT = 8;

/** The `Retry-After` sent with a refused upload, in seconds. */
const RETRY_AFTER_SECONDS = 5;

/** Where an admitted upload keeps the function that frees its place. */
const RELEASE_KEY = 'releaseUploadPlace';

/** Multipart uploads admitted and not yet done with, across the process. */
let inFlight = 0;

/**
 * Reads `UPLOAD_MAX_IN_FLIGHT` now, so a test (or an operator) can change it without a restart.
 *
 * @returns The configured limit, or 8 when unset or not a positive integer.
 */
export function maxUploadsInFlight(): number {
  const parsed = Number.parseInt(process.env.UPLOAD_MAX_IN_FLIGHT ?? '', 10);
  return Number.isInteger(parsed) && parsed >= 1 ? parsed : DEFAULT_MAX_IN_FLIGHT;
}

/**
 * Caps how many multipart uploads the API process holds at once. Multer keeps each upload's
 * files in memory (up to 20 files of 10 MB), and the SQL slot and queue limits apply only after
 * that, so without this cap the number of bodies held at once had no bound. Mount it on every
 * route that takes a multipart upload, after auth and before the parser, and wrap the route's
 * handler in {@link releasesUploadPlace}.
 *
 * A request that is not `multipart/form-data` passes through uncounted. Past
 * `UPLOAD_MAX_IN_FLIGHT` (default 8) an upload gets 503 `UPLOAD_BUSY` with `Retry-After: 5`
 * before any of its body is read, and its connection is closed after the answer so the unread
 * body is not drained either.
 *
 * An admitted upload holds its place for as long as the server may hold its body, and frees it
 * exactly once: when the response finishes, when the handler settles (see
 * {@link releasesUploadPlace}), when the parser fails (see {@link releaseUploadPlace}), or when
 * the connection closes before the whole body arrived. A connection that closes after the whole
 * body arrived frees nothing: the body is in memory and the handler is still working on it.
 *
 * @param req - The incoming request; its `Content-Type` and whether its body is complete are read.
 * @param res - Used to watch for the end of the exchange, and for the refusal's headers.
 * @param next - Called with no argument to admit, or with an {@link UploadBusyError}.
 */
export function uploadGate(req: Request, res: Response, next: NextFunction): void {
  if (!req.is('multipart/form-data')) return next();
  if (inFlight >= maxUploadsInFlight()) {
    res.setHeader('Retry-After', String(RETRY_AFTER_SECONDS));
    res.setHeader('Connection', 'close');
    return next(new UploadBusyError(RETRY_AFTER_SECONDS));
  }
  inFlight++;
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    inFlight--;
  };
  res.locals[RELEASE_KEY] = release;
  res.once('finish', release);
  res.once('close', () => {
    if (!req.complete) release();
  });
  next();
}

/**
 * Frees the place an admitted upload holds, if it holds one; later calls do nothing. For a path
 * that is done with the body without sending a response through the route's handler, such as a
 * parser failure.
 *
 * @param res - The upload's response.
 */
export function releaseUploadPlace(res: Response): void {
  const release: unknown = res.locals[RELEASE_KEY];
  if (typeof release === 'function') release();
}

/**
 * Wraps an upload route's final handler so the upload's place is freed once the handler has
 * settled, even when the client left and no response could be sent.
 *
 * @param handler - The route's handler; it must settle only when it is done with the body.
 * @returns A handler that runs `handler`, then frees the place.
 */
export function releasesUploadPlace(handler: (req: Request, res: Response, next: NextFunction) => Promise<void>): RequestHandler {
  return async (req, res, next) => {
    try {
      await handler(req, res, next);
    } finally {
      releaseUploadPlace(res);
    }
  };
}
