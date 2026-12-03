import { readFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { SqlError } from './sql-errors';
import type { XlsxResult } from './sql-ipc';
import { runPooledJobCollecting } from './sql-pool';

/** Time limit for converting one workbook, in ms. */
const XLSX_TIMEOUT_MS = 30_000;

/** Longest wait for a runner slot, in ms. */
const SLOT_WAIT_MS = 10_000;

/**
 * Converts an Excel workbook into one CSV per non-empty worksheet, in a pooled runner
 * process that streams it row by row, so memory stays flat in the row count and a workbook
 * that unpacks to an enormous size is stopped by the runner's ceiling, not in the API. The first non-empty row of a sheet is its header. Rows
 * are padded to the sheet's widest column. Dates
 * are ISO text, formulas are their cached values, a merged range keeps its value in the first
 * cell only, and empty sheets are left out.
 *
 * @param teamId - The uploading team; the conversion holds one of that team's SQL slots.
 * @param buffer - The `.xlsx` file's bytes (at most 10 MB, the upload limit).
 * @param maxSheets - Stop after this many non-empty sheets (the caller needs one more than it can store to know it is over).
 * @returns The sheets in workbook order, each with its name and CSV text; empty when the
 *   workbook holds no values at all.
 * @throws {SqlError} 400 `CSV_UNREADABLE` when the file is not a readable workbook, or needs
 *   more time or memory than the limits allow; 503 `SQL_BUSY` when no runner frees up in time.
 */
export async function xlsxToCsvs(teamId: string, buffer: Buffer, maxSheets = Number.MAX_SAFE_INTEGER): Promise<Array<{ sheet: string; csv: string }>> {
  try {
    const { collected } = await runPooledJobCollecting(
      (dir, paths) => ({ kind: 'xlsx', dir, file: paths[0], maxSheets }),
      { teamId, timeoutMs: XLSX_TIMEOUT_MS, slotWaitMs: SLOT_WAIT_MS, files: [{ name: 'book.xlsx', content: buffer }] },
      async (dir, result) =>
        Promise.all((result as XlsxResult).map(async (s) => ({ sheet: s.sheet, csv: await readFile(join(dir, basename(s.file)), 'utf8') }))),
    );
    return collected;
  } catch (err) {
    if (err instanceof SqlError && err.code === 'SQL_TIMEOUT') throw new SqlError('CSV_UNREADABLE', 'The Excel file took too long to read.');
    if (err instanceof SqlError && err.code === 'SQL_TOO_LARGE') {
      throw new SqlError('CSV_UNREADABLE', 'The Excel file needs more memory to read than the limit allows.');
    }
    throw err;
  }
}
