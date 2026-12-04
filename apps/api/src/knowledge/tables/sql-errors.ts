import { AppError } from '../../shared/errors';

/** Every code a tables-base CSV read or SQL run can fail with, and its HTTP status. */
const SQL_ERROR_STATUS = {
  /** DuckDB could not read the uploaded CSV (or it was empty). */
  CSV_UNREADABLE: 400,
  /** A PDF or Word file could not be parsed in the runner; the message is the parser's reason. */
  DOCUMENT_UNREADABLE: 400,
  /** A PDF is longer than the free plan's page cap; the message says how long. */
  DOCUMENT_TOO_LONG: 403,
  /** The text is not exactly one `SELECT` / `WITH … SELECT` statement. */
  SQL_NOT_SELECT: 400,
  /** DuckDB refused or failed the query: syntax, unknown table, blocked file access. */
  SQL_ERROR: 400,
  /** The query needed more memory than `SQL_MEMORY_LIMIT`; its runner process was killed. */
  SQL_TOO_LARGE: 400,
  /** A workbook sheet would pass the tables size limits as CSV. */
  KB_TABLES_LIMIT: 400,
  /** A row edit named an unknown column or a value the column's type cannot hold. */
  ROW_INVALID: 400,
  /** No query slot freed up within the wait limit. */
  SQL_BUSY: 503,
  /** The query ran past its time limit and was interrupted. */
  SQL_TIMEOUT: 408,
} as const;

/** A machine-readable code carried by {@link SqlError}. */
export type SqlErrorCode = keyof typeof SQL_ERROR_STATUS;

/**
 * A failure of the tables-base SQL sandbox or CSV reader. The message is written for the
 * model as much as for a person: it is returned as the tool result so the model can fix its
 * SQL, so it carries DuckDB's own reason and never a scratch file path.
 */
export class SqlError extends AppError {
  /**
   * @param code - One of {@link SqlErrorCode}; it fixes the HTTP status.
   * @param message - Readable reason, safe to show to the model and the user.
   */
  constructor(code: SqlErrorCode, message: string) {
    super(message, SQL_ERROR_STATUS[code], code);
  }
}
