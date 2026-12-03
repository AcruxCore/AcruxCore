import { runPooledJob, type JobFile } from './sql-pool';
import type { SandboxTable, SqlResult, SqlRunOptions } from './sql-types';

/** Most rows one call returns. */
export const MAX_SQL_ROWS = 200;

/** Largest serialized page of rows a call returns; rows past it are dropped and `truncated` set. */
export const MAX_RESULT_BYTES = 2 * 1024 * 1024;

/** Default time limit for loading and running, in ms. */
const DEFAULT_TIMEOUT_MS = 10_000;

/** Default wait for a free slot, in ms. */
const DEFAULT_SLOT_WAIT_MS = 10_000;

/**
 * Runs model-written SQL over a tables base's CSVs in a throwaway DuckDB that can reach
 * nothing but those tables, inside a pooled child process the API can kill. Every call
 * (spec §5.3, with the process boundary added after the security review):
 *
 * 1. waits for one of `SQL_MAX_CONCURRENCY` slots, within the team's share of them
 *    (`SQL_MAX_PER_TEAM`; at most `SQL_MAX_QUEUE` callers wait, half of them from one team; past
 *    that the call is refused at once), then calls `tables` when it is a loader, so a waiting
 *    call holds no CSV text, and takes an idle runner process (it has a minimal environment:
 *    no database URL, no API keys);
 * 2. writes each CSV into a fresh folder of the runner's own;
 * 3. in the runner: opens a new in-memory DuckDB (one thread, `SQL_MEMORY_LIMIT` as DuckDB's
 *    soft limit, no disk spilling, UTC) and has its parser check the SQL: after the trailing
 *    `;` and comments are dropped, `json_serialize_sql` (the text passed as a bound value, so
 *    it is parsed, never run) must find exactly one SELECT / WITH … SELECT;
 * 4. loads each CSV as its table with the stored column types, then turns off file and
 *    network access and locks the configuration;
 * 5. binds the SQL alone (so errors quote the model's own lines), counts its rows and reads
 *    one page of at most 200 with every cell cut at 500 characters inside DuckDB and the page
 *    cut at 2 MB;
 * 6. meanwhile the parent kills the runner when its memory passes its idle size plus
 *    `SQL_MEMORY_LIMIT` or when the time limit runs out, whichever statement is running;
 * 7. the database is closed and the folder deleted whatever happened.
 *
 * @param teamId - The team the query runs for; it waits within that team's share of the slots.
 * @param tables - The base's tables, or a loader for them (called once a slot is held; pass a
 *   loader whenever the CSV text is not already in memory). Names match
 *   `^[a-z_][a-z0-9_]{0,47}$` and are unique.
 * @param sql - The SQL as the model wrote it.
 * @param opts - Paging and, for tests, shorter limits; see {@link SqlRunOptions}.
 * @returns The page of rows, the result's columns and its total row count.
 * @throws {SqlError} 400 `SQL_NOT_SELECT` when the text is not exactly one SELECT;
 *   400 `SQL_ERROR` with DuckDB's reason when the query fails (syntax, unknown table, blocked
 *   file access); 400 `SQL_TOO_LARGE` past the memory limit; 408 `SQL_TIMEOUT` past the time
 *   limit; 503 `SQL_BUSY` when the wait queue is full or no slot frees up in time;
 *   400 `CSV_UNREADABLE` when a stored CSV no longer loads with its stored columns; whatever
 *   the loader throws.
 */
export async function runSandboxedSql(
  teamId: string,
  tables: SandboxTable[] | (() => Promise<SandboxTable[]>),
  sql: string,
  opts: SqlRunOptions = {},
): Promise<SqlResult> {
  const maxRows = Math.max(0, Math.min(Math.floor(opts.maxRows ?? MAX_SQL_ROWS), MAX_SQL_ROWS));
  const offset = Math.max(0, Math.floor(opts.offset ?? 0));
  // Names and columns only; the CSV text goes to disk and is not kept here.
  let shapes: Array<Omit<SandboxTable, 'csv'>> = [];
  const files = async (): Promise<JobFile[]> => {
    const loaded = typeof tables === 'function' ? await tables() : tables;
    shapes = loaded.map((t) => ({ name: t.name, columns: t.columns }));
    return loaded.map((t, i) => ({ name: `${i}.csv`, content: t.csv }));
  };
  const result = await runPooledJob(
    (dir, paths, memoryLimit) => ({
      kind: 'query',
      dir,
      tables: shapes.map((t, i) => ({ name: t.name, file: paths[i], columns: t.columns })),
      sql,
      maxRows,
      offset,
      memoryLimit,
      maxResultBytes: MAX_RESULT_BYTES,
    }),
    {
      teamId,
      timeoutMs: opts.timeoutMs ?? DEFAULT_TIMEOUT_MS,
      slotWaitMs: opts.slotWaitMs ?? DEFAULT_SLOT_WAIT_MS,
      files,
    },
  );
  return result as SqlResult;
}
