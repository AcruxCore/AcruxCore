import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { SqlError } from '../tables/sql-errors';
import type { DocumentJob, DocumentResult } from '../tables/sql-ipc';
import { parseDocumentText } from './parse-document';

/** Name of the text file the job leaves in its folder for the parent to read back. */
export const DOCUMENT_TEXT_FILE = 'text.txt';

/**
 * Runs inside a pooled runner process: reads a PDF or Word file from the job folder and writes
 * its text next to it. The text goes through a file rather than IPC because a 10 MB PDF can
 * hold more text than the parent accepts in one message.
 *
 * @param job - The document job; the file is `job.file` in `job.dir`.
 * @returns The name of the text file in the job folder.
 * @throws {SqlError} 400 `DOCUMENT_UNREADABLE` with the parser's reason when the file cannot be read.
 */
export async function runDocumentJob(job: DocumentJob): Promise<DocumentResult> {
  let text: string;
  try {
    text = await parseDocumentText(job.format, await readFile(job.file));
  } catch (err) {
    throw new SqlError('DOCUMENT_UNREADABLE', err instanceof Error ? err.message : String(err));
  }
  await writeFile(join(job.dir, DOCUMENT_TEXT_FILE), text, 'utf8');
  return DOCUMENT_TEXT_FILE;
}
