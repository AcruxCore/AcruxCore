import type { DuckDBConnection } from '@duckdb/node-api';
import { cappedSelect, jsonSafeRows } from './sql-values';

/** Sample rows kept per table for the query tool's description. */
export const SAMPLE_ROWS = 3;

/**
 * Reads a table's first rows as JSON-safe values with every cell capped inside DuckDB, the
 * same form a query result has. Runs inside the SQL runner child.
 *
 * @param connection - A connection holding the table.
 * @param from - A SELECT that yields the table's rows in the order to sample (ours, never caller text).
 * @returns Up to {@link SAMPLE_ROWS} rows, each an array in column order.
 */
export async function readSampleRows(connection: DuckDBConnection, from: string): Promise<unknown[][]> {
  const prepared = await connection.prepare(from);
  const names = Array.from({ length: prepared.columnCount }, (_, i) => prepared.columnName(i));
  const types = Array.from({ length: prepared.columnCount }, (_, i) => prepared.columnType(i));
  const { list, nested } = cappedSelect(names, types);
  const aliases = names.map((_, i) => `c${i}`).join(', ');
  const page = await connection.runAndReadAll(`SELECT ${list} FROM (\n${from}\n) AS q(${aliases}) LIMIT ${SAMPLE_ROWS}`);
  return jsonSafeRows(page, nested);
}
