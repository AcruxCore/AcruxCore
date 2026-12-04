import type { SqlColumn, SqlResult } from './sql-types';
import type { SqlErrorCode } from './sql-errors';

/** One table as the child loads it: the CSV is already on disk in the job folder. */
export type IpcTable = { name: string; file: string; columns: SqlColumn[] };

/** Run model SQL over the job folder's CSVs. */
export type QueryJob = {
  kind: 'query';
  dir: string;
  tables: IpcTable[];
  sql: string;
  maxRows: number;
  offset: number;
  memoryLimit: string;
  /** Largest serialized `rows` the child may send back; rows past it are dropped. */
  maxResultBytes: number;
};

/** What an inspect answers with: the columns, the row count and the first rows (JSON-safe, cells cut). */
export type InspectResult = { columns: SqlColumn[]; rowCount: number; sampleRows: unknown[][] };

/** Read one uploaded CSV and describe it. */
export type InspectJob = { kind: 'inspect'; dir: string; file: string; memoryLimit: string };

/** One value of a row edit, already text (or null) and paired with its stored column. */
export type EditValue = { column: string; type: string; value: string | null };

/**
 * Apply one add / update / delete to a table's CSV with our own parameterised statements and
 * write the result CSV to `out`. No caller text is ever part of a statement: values are bound
 * parameters; names and types come from the stored columns and are quoted.
 */
export type EditJob = {
  kind: 'edit';
  dir: string;
  file: string;
  out: string;
  columns: SqlColumn[];
  op: 'add' | 'update' | 'delete';
  /** 0-based position of the row to change (update, delete). */
  rowNumber: number;
  values: EditValue[];
  memoryLimit: string;
};

/**
 * What an edit answers with; the new CSV is the `out` file. `columns` are the table's columns
 * after the edit: the job's own, except a whole-number column widened to DOUBLE by a decimal.
 */
export type EditResult = { rowCount: number; sampleRows: unknown[][]; columns: SqlColumn[] };

/** Convert an Excel workbook to one CSV file per non-empty sheet, written into `dir`. */
export type XlsxJob = { kind: 'xlsx'; dir: string; file: string; /** Stop after this many non-empty sheets. */ maxSheets: number };

/** What an xlsx job answers with: each sheet's name and the file its CSV was written to. */
export type XlsxResult = Array<{ sheet: string; file: string }>;

/** Read the text of a PDF or Word file (`file`, in `dir`) and write it to a file in `dir`. */
export type DocumentJob = { kind: 'document'; dir: string; file: string; format: 'pdf' | 'docx'; /** Stricter PDF page cap (the free plan's); absent means the global one. */ maxPages?: number };

/** The name of the text file a document job wrote in its folder. */
export type DocumentResult = string;

/** Test-only: report the names of the child's environment variables. */
export type EnvJob = { kind: 'env' };

/** Test-only: answer with a string of `chars` characters, to exercise the parent's IPC cap. */
export type EchoJob = { kind: 'echo'; chars: number };

/** Every job kind. */
export type JobBody = QueryJob | InspectJob | EditJob | XlsxJob | DocumentJob | EnvJob | EchoJob;

/**
 * The child's own second-layer limits for one job, enforced by its watchdog thread even when
 * the parent is gone: a time budget in ms and an RSS ceiling in bytes (0 = none).
 */
export type JobWatch = { timeoutMs: number; ceilingBytes: number };

/** Any job the parent sends; `id` pairs it with its answer. */
export type SqlJob = JobBody & { id: number; watch: JobWatch };

/** What each job kind answers with. */
export type JobResult = SqlResult | InspectResult | EditResult | XlsxResult | string[] | string;

/** The child's message for a finished job. */
export type JobAnswer =
  | { id: number; ok: true; result: JobResult }
  | { id: number; ok: false; code: SqlErrorCode | 'INTERNAL'; message: string };

/** Sent once by a new child when DuckDB is loaded and it can take jobs. */
export type ReadyMessage = { ready: true };
