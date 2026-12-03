import { AppError } from './app-error';

/**
 * 400 `UPLOAD_ABORTED`: the client stopped sending an upload before its body was complete. It
 * is answered only when the connection can still carry an answer; usually the client is gone
 * and nothing is sent. Never a server fault, so it is not logged as one.
 */
export class UploadAbortedError extends AppError {
  constructor() {
    super('The upload stopped before the whole file arrived. Send it again.', 400, 'UPLOAD_ABORTED');
  }
}
