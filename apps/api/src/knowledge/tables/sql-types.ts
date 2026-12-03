/** One column of a table or query result, with DuckDB's type name (`BIGINT`, `VARCHAR`, `DECIMAL(18,3)` …). */
export type SqlColumn = { name: string; type: string };

/** A CSV to load as one table for a sandboxed run, with the columns stored at upload. */
export type SandboxTable = {
  /** Table name the model writes in its SQL; matches `^[a-z_][a-z0-9_]{0,47}$`. */
  name: string;
  /** The CSV text, header row included. */
  csv: string;
  /** Column names and types from {@link inspectCsv} at upload; the CSV is read with exactly these. */
  columns: SqlColumn[];
};

/**
 * What a sandboxed query returns. Every value is JSON-safe: integers too large for a JS
 * number and wide decimals come back as strings, dates and timestamps as ISO strings, and
 * text is cut at 500 characters.
 */
export type SqlResult = {
  columns: SqlColumn[];
  rows: unknown[][];
  /** Rows the query produced in total, before the row cap and offset. */
  rowCount: number;
  /** True when rows past the returned page exist. */
  truncated: boolean;
};

/** Per-call knobs for {@link runSandboxedSql}. */
export type SqlRunOptions = {
  /** Rows to return, at most 200 (larger values are capped). Default 200. */
  maxRows?: number;
  /** Rows to skip first, for paging. Default 0. */
  offset?: number;
  /** Time limit for loading and running, in ms. Default 10 000; tests shorten it. */
  timeoutMs?: number;
  /** How long to wait for a free query slot, in ms. Default 10 000; tests shorten it. */
  slotWaitMs?: number;
};
