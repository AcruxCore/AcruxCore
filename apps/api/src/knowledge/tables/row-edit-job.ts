import { rm } from 'node:fs/promises';
import { readSampleRows } from './sample-rows';
import { SqlError } from './sql-errors';
import type { DuckDBConnection } from '@duckdb/node-api';
import type { EditJob, EditResult, EditValue } from './sql-ipc';
import { redactScratchPaths, sqlIdentifier, sqlString, withScratchDuckDb } from './scratch-duckdb';
import { positionColumnName } from './position-column';
import { wholeNumberText } from './whole-number-text';

/** What a stored column type looks like (`BIGINT`, `DECIMAL(18,3)`, `TIMESTAMP WITH TIME ZONE`). */
const TYPE_NAME = /^[A-Za-z0-9_(), ]+$/;

/**
 * Integer column types. DuckDB's cast would round `'1.5'` to 2, so a fraction never goes
 * through a cast to one of these: the column is widened to DOUBLE first (see `widenForFractions`).
 */
const INTEGER_TYPE = /^U?(TINYINT|SMALLINT|INTEGER|BIGINT|HUGEINT)$/;

/** A plain whole number, which an integer column takes as it is. */
const WHOLE_NUMBER = /^\s*[+-]?\d+\s*$/;

/** A plain decimal number (`44.50`, `.5`, `1e-3`): what widens an integer column. */
const DECIMAL_NUMBER = /^\s*[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?\s*$/;

/**
 * The type an integer column is widened to. DOUBLE is what the upload's own type inference
 * gives a column holding `19.5`, so a widened column matches a file that had the decimal from
 * the start, and any later decimal fits without another change.
 */
const WIDENED_TYPE = 'DOUBLE';

/** 2^53: from here on not every whole number has an exact DOUBLE. */
const DOUBLE_EXACT_LIMIT = 9007199254740992;

/** Our own working table inside the job's private in-memory database. */
const WORK_TABLE = 'edit_t';

/**
 * Child side of {@link applyRowEdit}: loads the CSV with its stored columns, applies one
 * add / update / delete and writes the table back as CSV to `job.out`, in the original row
 * order (a new row goes last).
 *
 * File access stays on, because the CSV is read from and written to the job folder. That is
 * safe here, unlike in {@link runQueryJob}: only statements written in this file run, values
 * are bound parameters, and every name is identifier-quoted from the stored columns, so no
 * caller text is ever executed as SQL. The memory ceiling, deadline and minimal environment
 * of the runner process apply as for any job.
 *
 * A decimal number sent to a whole-number column (one the upload typed `BIGINT` because every
 * value was whole) widens that column to DOUBLE rather than being refused; the returned
 * `columns` carry the new type, and the caller stores them with the CSV. A whole number in
 * exponent form (`1e3`) is not a decimal: it is stored as its plain digits and widens nothing.
 *
 * @param job - The edit job; the CSV is `job.file` in `job.dir`.
 * @returns The new row count, the first three rows and the columns (types widened where a
 *   decimal arrived); the CSV is the `out` file.
 * @throws {SqlError} 400 `ROW_INVALID` when a value does not cast to its column's type (text in
 *   a numeric column), a decimal goes to a whole-number column holding values DOUBLE cannot keep
 *   exactly, or the row does not exist; 400 `CSV_UNREADABLE` when the stored CSV no longer loads.
 */
export async function runEditJob(job: EditJob): Promise<EditResult> {
  for (const c of job.columns) {
    if (!TYPE_NAME.test(c.type)) throw new Error(`Stored column type is not a plain type name: ${c.type}`);
  }
  const typeOf = new Map(job.columns.map((c) => [c.name, c.type]));
  const pos = positionColumnName(job.columns.map((c) => c.name));
  const table = sqlIdentifier(WORK_TABLE);
  const position = sqlIdentifier(pos);
  const allColumns = job.columns.map((c) => sqlIdentifier(c.name)).join(', ');
  const fileColumns = job.columns.map((c) => `${sqlString(c.name)}: ${sqlString(c.type)}`).join(', ');

  return withScratchDuckDb(job.memoryLimit, async (connection) => {
    try {
      await connection.run(
        `CREATE TABLE ${table} AS SELECT row_number() OVER () - 1 AS ${position}, * FROM read_csv(${sqlString(job.file)}, header = true, columns = {${fileColumns}})`,
      );
    } catch (err) {
      const reason = redactScratchPaths(err instanceof Error ? err.message : String(err), job.dir, new Map([[job.file, 'the table']]));
      throw new SqlError('CSV_UNREADABLE', `The table could not be loaded: ${reason}`);
    }
    await rm(job.file, { force: true });

    for (const v of job.values) {
      if (!typeOf.has(v.column)) throw new SqlError('ROW_INVALID', `Unknown column "${v.column}".`);
    }
    const given: EditValue[] = [];
    if (job.op !== 'delete') {
      for (const v of job.values) given.push({ ...v, value: await wholeForInteger(connection, v, typeOf) });
      await widenForFractions(connection, table, typeOf, given);
    }

    // Types come from the child's own column map (widened above), never from the job's values.
    const values = given.map((v) => ({ ...v, type: typeOf.get(v.column)! }));
    if (job.op !== 'delete') {
      for (const v of values) {
        try {
          await connection.run(`SELECT CAST(? AS ${v.type})`, [v.value]);
        } catch (err) {
          const reason = (err instanceof Error ? err.message : String(err)).split('\n')[0];
          throw new SqlError('ROW_INVALID', `The value for column "${v.column}" is not a valid ${v.type}: ${reason}`);
        }
      }
    }
    const casts = values.map((v) => `CAST(? AS ${v.type})`);
    const params = values.map((v) => v.value);

    if (job.op === 'add') {
      const names = [position, ...values.map((v) => sqlIdentifier(v.column))].join(', ');
      await connection.run(
        `INSERT INTO ${table} (${names}) SELECT (SELECT coalesce(max(${position}), -1) + 1 FROM ${table}), ${casts.join(', ')}`,
        params,
      );
    } else {
      const found = await connection.runAndReadAll(`SELECT count(*)::DOUBLE FROM ${table} WHERE ${position} = ?`, [job.rowNumber]);
      if (Number(found.getRowsJson()[0][0]) !== 1) throw new SqlError('ROW_INVALID', `Row ${job.rowNumber} does not exist.`);
      if (job.op === 'update') {
        const sets = values.map((v, i) => `${sqlIdentifier(v.column)} = ${casts[i]}`).join(', ');
        await connection.run(`UPDATE ${table} SET ${sets} WHERE ${position} = ?`, [...params, job.rowNumber]);
      } else {
        await connection.run(`DELETE FROM ${table} WHERE ${position} = ?`, [job.rowNumber]);
      }
    }

    const ordered = `SELECT ${allColumns} FROM ${table} ORDER BY ${position}`;
    await connection.run(`COPY (${ordered}) TO ${sqlString(job.out)} (FORMAT csv, HEADER true)`);
    const count = await connection.runAndReadAll(`SELECT count(*)::DOUBLE FROM ${table}`);
    return {
      rowCount: Number(count.getRowsJson()[0][0]),
      sampleRows: await readSampleRows(connection, ordered),
      columns: job.columns.map((c) => ({ name: c.name, type: typeOf.get(c.name)! })),
    };
  });
}

/**
 * A whole number written in exponent form (`1e3`, `1.5E+3`) for an integer column, as the
 * plain digits that column takes (`1000`, `1500`), so it does not widen the column. Any other
 * value is returned as it is: `1e-3` still has a fraction and widens, and so does a whole
 * number too large for the column (`1e30` in a BIGINT), as it did before.
 */
async function wholeForInteger(connection: DuckDBConnection, v: EditValue, typeOf: Map<string, string>): Promise<string | null> {
  const type = typeOf.get(v.column)!;
  if (v.value === null || !/[eE]/.test(v.value) || !INTEGER_TYPE.test(type)) return v.value;
  const digits = wholeNumberText(v.value);
  if (digits === null) return v.value;
  const fits = await connection.runAndReadAll(`SELECT TRY_CAST(? AS ${type}) IS NOT NULL`, [digits]);
  return fits.getRowsJson()[0][0] === true ? digits : v.value;
}

/**
 * Widens to DOUBLE every integer column that is sent a decimal number, updating `typeOf`.
 * Text that is not a number is left for the cast check, which refuses it. A column holding a
 * value of magnitude 2^53 or more is not widened (DOUBLE would silently change that value);
 * the decimal is refused instead.
 *
 * @throws {SqlError} 400 `ROW_INVALID` for a value that is not a plain number, or a column too
 *   large to widen exactly.
 */
async function widenForFractions(connection: DuckDBConnection, table: string, typeOf: Map<string, string>, values: EditValue[]): Promise<void> {
  for (const v of values) {
    const type = typeOf.get(v.column)!;
    if (v.value === null || !INTEGER_TYPE.test(type) || WHOLE_NUMBER.test(v.value)) continue;
    if (!DECIMAL_NUMBER.test(v.value)) {
      throw new SqlError('ROW_INVALID', `The value for column "${v.column}" is not a valid ${type}: it must be a number.`);
    }
    const column = sqlIdentifier(v.column);
    const large = await connection.runAndReadAll(`SELECT count(*)::DOUBLE FROM ${table} WHERE abs(${column}::DOUBLE) >= ${DOUBLE_EXACT_LIMIT}`);
    if (Number(large.getRowsJson()[0][0]) > 0) {
      throw new SqlError(
        'ROW_INVALID',
        `The value for column "${v.column}" must be a whole number: the column holds whole numbers too large to keep exact with decimals.`,
      );
    }
    await connection.run(`ALTER TABLE ${table} ALTER COLUMN ${column} SET DATA TYPE ${WIDENED_TYPE}`);
    typeOf.set(v.column, WIDENED_TYPE);
  }
}
