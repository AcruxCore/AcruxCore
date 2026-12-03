import type { Request, Response, NextFunction } from 'express';
import multer from 'multer';
import { PayloadTooLargeError, UploadAbortedError, ValidationError } from '../../shared/errors';
import { MAX_DOCUMENT_BYTES, MAX_FILES_PER_UPLOAD } from './documents.types';
import { releaseUploadPlace } from './upload-gate';

/** Most non-file fields an upload may carry. The clients send none; the files go in `files`. */
const MAX_TEXT_FIELDS = 10;
/** Largest non-file field. Busboy's default is 1 MB per field with no cap on the count. */
const MAX_TEXT_FIELD_BYTES = 64 * 1024;

// Every limit is set, not just the file ones: memory storage buffers each text field into
// `req.body`, so with busboy's defaults one request of thousands of 1 MB fields could fill
// the API's heap. Going over any limit is a 400 (see `uploadFiles`).
// Browsers send a file name as raw UTF-8 with no charset; multer's default reads it as Latin-1,
// which stored `résumé.txt` as `rÃ©sumÃ©.txt`.
const parser = multer({
  storage: multer.memoryStorage(),
  defParamCharset: 'utf8',
  limits: {
    fileSize: MAX_DOCUMENT_BYTES,
    files: MAX_FILES_PER_UPLOAD,
    fields: MAX_TEXT_FIELDS,
    fieldSize: MAX_TEXT_FIELD_BYTES,
    parts: MAX_FILES_PER_UPLOAD + MAX_TEXT_FIELDS,
  },
}).array('files', MAX_FILES_PER_UPLOAD);

/**
 * Parses a `multipart/form-data` upload into `req.files` (memory storage) and leaves any
 * other request untouched. Multer's own errors become this API's typed errors, so the
 * global error middleware answers them: an oversize file is a 413, anything else a 400.
 *
 * A client that stops sending before the body is complete (it aborted or dropped the
 * connection) is not a server fault: it gets 400 `UPLOAD_ABORTED` when its connection can still
 * carry an answer, and nothing otherwise. Any failure here frees the upload's place in the
 * upload gate, because the parser keeps no part of a failed body.
 */
export function uploadFiles(req: Request, res: Response, next: NextFunction): void {
  if (!req.is('multipart/form-data')) return next();
  parser(req, res, (err: unknown) => {
    if (!err) return next();
    releaseUploadPlace(res);
    if (err instanceof multer.MulterError) {
      if (err.code === 'LIMIT_FILE_SIZE') return next(new PayloadTooLargeError('Each file must be 10 MB or smaller.'));
      return next(new ValidationError(`Upload rejected: ${err.message}. Send up to ${MAX_FILES_PER_UPLOAD} files in the "files" field.`));
    }
    if (!req.complete && (req.destroyed || req.socket.destroyed)) {
      if (res.headersSent || res.destroyed || req.socket.destroyed) return;
      return next(new UploadAbortedError());
    }
    next(err);
  });
}
