import { rm } from 'node:fs/promises';
import type { DuckDBConnection, DuckDBType } from '@duckdb/node-api';
import { SqlError } from './sql-errors';
import { readSampleRows } from './sample-rows';
import type { InspectJob, InspectResult, QueryJob } from './sql-ipc';
import { stripStatementEnd } from './sql-statement-end';
import type { SqlResult } from './sql-types';
import { cappedSelect, jsonSafeRows, MAX_CELL_TEXT } from './sql-values';
import { redactScratchPaths, sqlIdentifier, sqlString, withScratchDuckDb } from './scratch-duckdb';

/** What the model is told when its text is not one SELECT. */
const NOT_SELECT_MESSAGE = 'Only one SELECT (or WITH … SELECT) statement is allowed. Rewrite it as a single read-only query.';

/** DuckDB's soft limit tripped before the parent's hard one. */
const DUCKDB_OOM = /^Out of Memory Error/;

/** The shape of `json_serialize_sql`'s answer that matters here. */
type SerializedSql = { error?: boolean; error_type?: string; error_message?: string; statements?: unknown[] };

/**
 * Child side of {@link runSandboxedSql}: checks the SQL is one SELECT, loads the CSVs with
 * their stored columns, turns file and network access off and locks the configuration, then
 * counts the rows and reads one capped page.
 *
 * @param job - The query job; its CSVs are already in `job.dir`.
 * @returns The page, its columns and the total row count.
 * @throws {SqlError} `SQL_NOT_SELECT`, `SQL_ERROR`, `SQL_TOO_LARGE` (DuckDB's own memory
 *   limit) or `CSV_UNREADABLE` (a stored CSV no longer loads).
 */
export async function runQueryJob(job: QueryJob): Promise<SqlResult> {
  return withScratchDuckDb(job.memoryLimit, async (connection) => {
    const inner = await singleSelect(connection, job.sql);
    await loadTables(connection, job);
    await connection.run('SET enable_external_access = false');
    await connection.run('SET lock_configuration = true');
    try {
      return await readPage(connection, inner, job);
    } catch (err) {
      if (err instanceof SqlError) throw err;
      const message = err instanceof Error ? err.message : String(err);
      if (DUCKDB_OOM.test(message)) throw new SqlError('SQL_TOO_LARGE', 'The query used more than the memory limit. Narrow it or aggregate first.');
      throw new SqlError('SQL_ERROR', redactScratchPaths(withoutWrapperLines(message), job.dir));
    }
  });
}

/**
 * Child side of {@link inspectCsv}: reads the CSV once, header row first, scanning every row
 * to pick each column's type, counts the rows and reads the first three.
 *
 * @param job - The inspect job; the CSV is `job.file` in `job.dir`.
 * @returns The columns in file order, the number of data rows and up to three sample rows.
 * @throws {SqlError} 400 `CSV_UNREADABLE` with DuckDB's reason.
 */
export async function runInspectJob(job: InspectJob): Promise<InspectResult> {
  return withScratchDuckDb(job.memoryLimit, async (connection) => {
    try {
      await connection.run(`CREATE TABLE upload AS SELECT * FROM read_csv(${sqlString(job.file)}, header = true, sample_size = -1)`);
      // In DuckDB's memory now; the tenant's file must not wait on disk for a crash to strand it.
      await rm(job.file, { force: true });
      const shape = await connection.runAndReadAll('SELECT * FROM upload LIMIT 0');
      const types = shape.columnTypes();
      const columns = shape.columnNames().map((name, i) => ({ name, type: types[i].toString() }));
      if (columns.some((c) => c.name.length > MAX_CELL_TEXT)) {
        throw new SqlError('CSV_UNREADABLE', `The CSV file could not be read: a column name is longer than ${MAX_CELL_TEXT} characters.`);
      }
      const count = await connection.runAndReadAll('SELECT count(*)::DOUBLE AS n FROM upload');
      const sampleRows = await readSampleRows(connection, 'SELECT * FROM upload');
      return { columns, rowCount: Number(count.getRowsJson()[0][0]), sampleRows };
    } catch (err) {
      if (err instanceof SqlError) throw err;
      const reason = err instanceof Error ? err.message : String(err);
      const clean = redactScratchPaths(reason, job.dir, new Map([[job.file, 'the file']]));
      throw new SqlError('CSV_UNREADABLE', `The CSV file could not be read: ${clean}`);
    }
  });
}

/**
 * Checks with DuckDB's parser that `sql` is exactly one SELECT and returns it without its
 * trailing `;` and comments. The text is a bound value handed to a parse-only function,
 * never part of a statement, so this is safe before the lock.
 */
async function singleSelect(connection: DuckDBConnection, sql: string): Promise<string> {
  const inner = stripStatementEnd(sql);
  const reader = await connection.runAndReadAll('SELECT json_serialize_sql(?::VARCHAR)', [inner]);
  const parsed = JSON.parse(String(reader.getRowsJson()[0][0])) as SerializedSql;
  if (parsed.error) {
    if (parsed.error_type === 'parser') throw new SqlError('SQL_ERROR', `Parser Error: ${parsed.error_message ?? 'syntax error'}`);
    throw new SqlError('SQL_NOT_SELECT', NOT_SELECT_MESSAGE);
  }
  if (parsed.statements?.length !== 1) throw new SqlError('SQL_NOT_SELECT', NOT_SELECT_MESSAGE);
  return inner;
}

/** Loads each CSV as its table with the stored columns, deleting each file once loaded. */
async function loadTables(connection: DuckDBConnection, job: QueryJob): Promise<void> {
  for (const table of job.tables) {
    const columns = table.columns.map((c) => `${sqlString(c.name)}: ${sqlString(c.type)}`).join(', ');
    try {
      await connection.run(
        `CREATE TABLE ${sqlIdentifier(table.name)} AS SELECT * FROM read_csv(${sqlString(table.file)}, header = true, columns = {${columns}})`,
      );
    } catch (err) {
      const reason = redactScratchPaths(err instanceof Error ? err.message : String(err), job.dir, new Map([[table.file, table.name]]));
      throw new SqlError('CSV_UNREADABLE', `Table "${table.name}" could not be loaded: ${reason}`);
    }
    // In DuckDB's memory now; the tenant's file must not wait on disk for a crash to strand it.
    await rm(table.file, { force: true });
  }
}

/**
 * Binds the model's SQL on its own first, so a binder error (unknown column or table) quotes
 * the model's own lines, then counts its rows and reads one capped page, each as a subquery.
 * The newlines around `inner` keep a trailing `-- comment` from swallowing the bracket.
 */
async function readPage(connection: DuckDBConnection, inner: string, job: QueryJob): Promise<SqlResult> {
  let names: string[];
  let types: DuckDBType[];
  try {
    const prepared = await connection.prepare(inner);
    names = Array.from({ length: prepared.columnCount }, (_, i) => prepared.columnName(i));
    types = Array.from({ length: prepared.columnCount }, (_, i) => prepared.columnType(i));
  } catch (err) {
    throw new SqlError('SQL_ERROR', redactScratchPaths(err instanceof Error ? err.message : String(err), job.dir));
  }

  const count = await connection.runAndReadAll(`SELECT count(*)::DOUBLE AS n FROM (\n${inner}\n) AS q`);
  const rowCount = Number(count.getRowsJson()[0][0]);

  const { list, nested } = cappedSelect(names, types);
  const aliases = names.map((_, i) => `c${i}`).join(', ');
  const page = await connection.runAndReadAll(`SELECT ${list} FROM (\n${inner}\n) AS q(${aliases}) LIMIT ? OFFSET ?`, [
    job.maxRows,
    job.offset,
  ]);
  const allRows = jsonSafeRows(page, nested);

  // Keep the answer under the IPC cap: stop at the row that would cross it.
  const rows: unknown[][] = [];
  let bytes = 2;
  for (const row of allRows) {
    bytes += JSON.stringify(row).length + 1;
    if (bytes > job.maxResultBytes) break;
    rows.push(row);
  }

  const columns = names.map((name, i) => ({ name: name.slice(0, MAX_CELL_TEXT), type: types[i].toString() }));
  return { columns, rows, rowCount, truncated: job.offset + rows.length < rowCount };
}

/**
 * Drops the `LINE n:` excerpt from a runtime error raised by the wrapper statements: those
 * line numbers count the wrapper, not the model's SQL. Binder and parser errors never get
 * here (they are raised on the model's SQL alone).
 */
function withoutWrapperLines(message: string): string {
  return message.replace(/\n*LINE \d+:[^\n]*(\n[ \t]*\^+)?/g, '').trimEnd();
}
