import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { SqlError } from './sql-errors';
import type { EditResult, EditValue } from './sql-ipc';
import { runPooledJobCollecting } from './sql-pool';
import type { SqlColumn } from './sql-types';

/** Time limit for one row edit, in ms. Re-writing a 10 MB CSV takes well under a second. */
const EDIT_TIMEOUT_MS = 15_000;

/** Longest wait for a runner slot, in ms. */
const SLOT_WAIT_MS = 10_000;

/** One change to a table's rows. */
export type RowEdit = {
  op: 'add' | 'update' | 'delete';
  /** 0-based position of the row to change; required for `update` and `delete`. */
  rowNumber?: number;
  /** Column name to value; required (and non-empty) for `add` and `update`. */
  values?: Record<string, unknown>;
};

/**
 * A table after an edit. `columns` are its columns now: a whole-number column that was sent a
 * decimal comes back widened to DOUBLE, so they must be stored with the CSV.
 */
export type EditedTable = { csv: string; rowCount: number; sampleRows: unknown[][]; columns: SqlColumn[] };

/** Turns one caller value into the text DuckDB casts to the column's type, or null. */
function valueText(column: string, value: unknown): string | null {
  if (value === null) return null;
  if (typeof value === 'string') return value === '' ? null : value;
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  throw new SqlError('ROW_INVALID', `The value for column "${column}" must be text, a number, true/false or null.`);
}

/**
 * Applies one add, update or delete to a table's CSV and returns the new CSV, in a pooled
 * runner process (the same memory and time ceilings, minimal environment and own temp folder
 * as SQL queries). A new row goes last; an update changes only the named columns; the other
 * columns and their order are untouched. A decimal sent to a whole-number column widens that
 * column to DOUBLE (returned in `columns`) instead of being refused.
 *
 * Nothing the caller sent is ever executed as SQL: values are bound parameters that DuckDB
 * casts to the column's type (an empty string means null), and column names must be in
 * `columns`. The job runs with file access on because it must write the CSV out; only our
 * own statements run there (see `runEditJob`).
 *
 * @param teamId - The team that owns the table; the edit holds one of that team's SQL slots.
 * @param csv - The table's current CSV text, header row first, or a loader for it, called only
 *   once the edit holds a runner slot (so a queued edit holds no table text).
 * @param columns - The stored columns; the CSV is read with exactly these.
 * @param edit - What to change. `rowNumber` must exist for `update` and `delete`.
 * @returns The new CSV, its row count, the first three rows and the columns after the edit.
 * @throws {SqlError} 400 `ROW_INVALID` for an unknown column, a value that is not a scalar or
 *   does not cast to the column's type (text in a numeric column), a decimal for a whole-number
 *   column holding values of 2^53 or more, no values on an add or update, or a missing row;
 *   408 `SQL_TIMEOUT`, 400 `SQL_TOO_LARGE`, 503 `SQL_BUSY` from the pool; whatever the loader throws.
 */
export async function applyRowEdit(teamId: string, csv: string | (() => Promise<string>), columns: SqlColumn[], edit: RowEdit): Promise<EditedTable> {
  const typeOf = new Map(columns.map((c) => [c.name, c.type]));
  let values: EditValue[] = [];
  if (edit.op !== 'delete') {
    const given = edit.values ?? {};
    const names = Object.keys(given);
    if (names.length === 0) throw new SqlError('ROW_INVALID', 'Send at least one column value.');
    const unknown = names.filter((n) => !typeOf.has(n));
    if (unknown.length > 0) {
      throw new SqlError('ROW_INVALID', `Unknown column ${unknown.map((n) => `"${n}"`).join(', ')}. Columns are: ${columns.map((c) => c.name).join(', ')}.`);
    }
    values = columns.filter((c) => names.includes(c.name)).map((c) => ({ column: c.name, type: c.type, value: valueText(c.name, given[c.name]) }));
  }
  if (edit.op !== 'add' && (edit.rowNumber === undefined || !Number.isInteger(edit.rowNumber) || edit.rowNumber < 0)) {
    throw new SqlError('ROW_INVALID', 'rowNumber must be a whole number, 0 or more.');
  }

  const { collected, result } = await runPooledJobCollecting(
    (dir, paths, memoryLimit) => ({
      kind: 'edit',
      dir,
      file: paths[0],
      out: join(dir, 'out.csv'),
      columns,
      op: edit.op,
      rowNumber: edit.rowNumber ?? 0,
      values,
      memoryLimit,
    }),
    { teamId, timeoutMs: EDIT_TIMEOUT_MS, slotWaitMs: SLOT_WAIT_MS, files: async () => [{ name: 'table.csv', content: typeof csv === 'function' ? await csv() : csv }] },
    (dir) => readFile(join(dir, 'out.csv'), 'utf8'), // a fixed name inside the job folder
  );
  const { rowCount, sampleRows, columns: after } = result as EditResult;
  return { csv: collected, rowCount, sampleRows, columns: after };
}
