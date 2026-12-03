import { SqlError } from './sql-errors';
import { runPooledJob } from './sql-pool';
import type { InspectResult } from './sql-ipc';

/** Time limit for reading one upload, in ms. A 10 MB CSV reads in about 200 ms. */
const INSPECT_TIMEOUT_MS = 10_000;

/** Longest wait for a runner slot, in ms. */
const SLOT_WAIT_MS = 10_000;

/**
 * Reads an uploaded CSV once with DuckDB, in a pooled runner process: the header row names
 * the columns (DuckDB renames duplicates, e.g. `name`, `name_1`, and drops a UTF-8 BOM), every
 * row is scanned to pick each column's type, so a stray `N/A` on row 30 000 makes the column
 * VARCHAR rather than failing the read later, and the rows are counted. The returned columns
 * are what {@link runSandboxedSql} loads the CSV with on every query.
 *
 * @param teamId - The uploading team; the read holds one of that team's SQL slots.
 * @param csv - The CSV text, header row first.
 * @returns The columns in file order, the number of data rows (0 for a header-only file) and
 *   the first three rows as JSON-safe arrays (what the query tool's description shows).
 * @throws {SqlError} 400 `CSV_UNREADABLE` with DuckDB's reason when the file is empty, cannot
 *   be parsed, or needs more time or memory than a query may use; 503 `SQL_BUSY` when no
 *   runner frees up in time.
 */
export async function inspectCsv(teamId: string, csv: string): Promise<InspectResult> {
  if (csv.replace(/^﻿/, '').trim() === '') {
    throw new SqlError('CSV_UNREADABLE', 'The CSV file is empty.');
  }
  try {
    const result = await runPooledJob((dir, paths, memoryLimit) => ({ kind: 'inspect', dir, file: paths[0], memoryLimit }), {
      teamId,
      timeoutMs: INSPECT_TIMEOUT_MS,
      slotWaitMs: SLOT_WAIT_MS,
      files: [{ name: 'upload.csv', content: csv }],
    });
    return result as InspectResult;
  } catch (err) {
    if (err instanceof SqlError && err.code === 'SQL_TIMEOUT') throw new SqlError('CSV_UNREADABLE', 'The CSV file took too long to read.');
    if (err instanceof SqlError && err.code === 'SQL_TOO_LARGE') throw new SqlError('CSV_UNREADABLE', 'The CSV file needs more memory to read than the limit allows.');
    throw err;
  }
}
