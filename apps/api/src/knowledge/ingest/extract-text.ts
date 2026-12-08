import { readFile, stat } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { AppError, UploadBusyError, ValidationError } from '../../shared/errors';
import { MAX_DOCUMENT_BYTES } from '../documents/documents.types';
import { SqlError } from '../tables/sql-errors';
import type { DocumentResult } from '../tables/sql-ipc';
import { runPooledJobCollecting } from '../tables/sql-pool';
import type { DocumentFormat } from './parse-document';

/** File extensions a knowledge base accepts, and the media type stored for each. */
export const SUPPORTED_TYPES: Record<string, string> = {
  '.txt': 'text/plain',
  '.md': 'text/markdown',
  '.pdf': 'application/pdf',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
};

/** Time limit for reading one PDF or Word file, in ms. */
const DOCUMENT_TIMEOUT_MS = 30_000;

/** Longest wait for a runner slot, in ms. */
const SLOT_WAIT_MS = 10_000;

/** How each binary format is named in an error. */
const FORMAT_LABEL: Record<DocumentFormat, string> = { pdf: 'a PDF', docx: 'a Word document' };

/**
 * @param filename - The uploaded file's name.
 * @returns Its lower-cased extension including the dot, or '' when it has none.
 */
export function extensionOf(filename: string): string {
  const dot = filename.lastIndexOf('.');
  return dot === -1 ? '' : filename.slice(dot).toLowerCase();
}

/**
 * Reads a PDF or Word file in a pooled runner process. Both formats can unpack to far more
 * than their size on disk (a 10 KB `.docx` to a million paragraphs, a 1 KB PDF to a million
 * claimed pages), and parsing them in the API or worker process exhausted its heap and stopped
 * it for every team. The runner is killed at its memory ceiling or after
 * {@link DOCUMENT_TIMEOUT_MS}, and the read counts against the team's share of runner slots.
 * The text it writes is refused over {@link MAX_DOCUMENT_BYTES}, the same limit as a text file
 * or pasted text, before this process reads any of it.
 */
async function extractInRunner(teamId: string, filename: string, format: DocumentFormat, buf: Buffer, maxPdfPages?: number): Promise<string> {
  const what = `"${filename}" as ${FORMAT_LABEL[format]}`;
  try {
    const { collected } = await runPooledJobCollecting(
      (dir, paths) => ({ kind: 'document', dir, file: paths[0]!, format, maxPages: maxPdfPages }),
      { teamId, timeoutMs: DOCUMENT_TIMEOUT_MS, slotWaitMs: SLOT_WAIT_MS, files: [{ name: `upload.${format}`, content: buf }] },
      async (dir, result) => {
        const path = join(dir, basename(result as DocumentResult));
        // Checked before reading, so an oversize text never enters this process.
        if ((await stat(path)).size > MAX_DOCUMENT_BYTES) {
          throw new ValidationError(`Could not read ${what}: its text is larger than 10 MB. Split it into smaller files.`);
        }
        return readFile(path, 'utf8');
      },
    );
    return collected;
  } catch (err) {
    if (!(err instanceof SqlError)) throw err;
    switch (err.code) {
      case 'DOCUMENT_TOO_LONG':
        throw new AppError(`Could not read ${what}: ${err.message}. This knowledge base uses the free embedding model. Move it to your own key, or create one on your own embedding model, to add longer PDFs.`, 403, 'FREE_PLAN_LIMIT');
      case 'DOCUMENT_UNREADABLE':
        throw new ValidationError(`Could not read ${what}: ${err.message}`);
      case 'SQL_TIMEOUT':
        throw new ValidationError(`Could not read ${what}: it took longer than ${DOCUMENT_TIMEOUT_MS / 1000} seconds.`);
      case 'SQL_TOO_LARGE':
        throw new ValidationError(`Could not read ${what}: it needs more memory to read than the limit allows.`);
      case 'SQL_ERROR':
        throw new ValidationError(`Could not read ${what}: the reader stopped before it finished.`);
      case 'SQL_BUSY':
        throw new UploadBusyError(5);
      default:
        throw err;
    }
  }
}

/**
 * Plain text of an uploaded file. The extension decides how it is read, because browsers
 * send `.md` under several media types. PDF and Word files are parsed in a pooled runner
 * process, never in the calling one.
 *
 * @param teamId - The team the file belongs to; a PDF or Word read holds one of its runner slots.
 * @param filename - Uploaded name; its extension must be `.txt`, `.md`, `.pdf` or `.docx`.
 * @param buf - File bytes.
 * @param maxPdfPages - A stricter PDF page cap, for a free-plan team; omit for the global one.
 * @returns The text; empty for a scanned PDF with no text layer. A Word document keeps its
 *   headings as Markdown (`#` to `######`), lists as `- `/`1. ` lines and tables as ` | ` rows.
 * @throws {ValidationError} Any other extension, or a PDF or Word document that cannot be parsed,
 *   needs more than the runner's time or memory, or whose text is over 10 MB as UTF-8.
 * @throws {AppError} 403 `FREE_PLAN_LIMIT` for a PDF longer than `maxPdfPages`.
 * @throws {UploadBusyError} 503 when no runner slot frees up in time.
 */
export async function extractText(teamId: string, filename: string, buf: Buffer, maxPdfPages?: number): Promise<string> {
  const ext = extensionOf(filename);
  if (ext === '.txt' || ext === '.md') return buf.toString('utf8');
  if (ext === '.pdf') return extractInRunner(teamId, filename, 'pdf', buf, maxPdfPages);
  if (ext === '.docx') return extractInRunner(teamId, filename, 'docx', buf);
  if (ext === '.csv' || ext === '.xlsx') {
    throw new ValidationError(
      `"${filename}" is a spreadsheet. Documents bases take .txt, .md, .pdf or .docx; upload spreadsheets to a tables knowledge base instead.`,
    );
  }
  throw new ValidationError(`"${filename}" is not supported. Upload .txt, .md, .pdf or .docx files.`);
}
