import { AppError } from './app-error';

/**
 * 503 `UPLOAD_BUSY`: the API process already holds `UPLOAD_MAX_IN_FLIGHT` upload bodies, so
 * this one is refused before any of it is read. A retry in a few seconds usually succeeds.
 * `retryAfter` is the `Retry-After` the upload gate sends with it, in seconds.
 */
export class UploadBusyError extends AppError {
  /**
   * @param retryAfter - Seconds the caller should wait before retrying; sent as `Retry-After`.
   */
  constructor(readonly retryAfter: number) {
    super('Too many uploads are in progress right now. Try again in a few seconds.', 503, 'UPLOAD_BUSY');
  }
}
