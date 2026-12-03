import { DuckDBInstance, type DuckDBConnection } from '@duckdb/node-api';

/**
 * Secret and extension folder of every scratch database: a fixed path that names nothing on the
 * host. The defaults sit under the home folder, and the model's SQL can read any setting
 * (`duckdb_settings()`, `current_setting(…)`), so pointing them at the job folder showed it the
 * temp path and the API's process id. Nothing is ever read or written there: persistent
 * secrets and extension install and load are all off.
 */
const NO_HOST_DIR = '/nonexistent';

/**
 * Runs `work` against a brand-new in-memory DuckDB, then closes it whatever happened. Nothing
 * survives between calls. Runs inside the SQL runner child process.
 *
 * The database starts with one thread, `memoryLimit` as DuckDB's own (soft) limit, no
 * spilling to disk (`temp_directory` empty), no extension auto-install or auto-load, its
 * secret and extension folders pointed at {@link NO_HOST_DIR} so no setting shows a host path,
 * and the UTC time zone. File and network access stay on: the caller loads its CSVs and must then
 * turn them off and lock the configuration itself before running anything it did not write.
 *
 * @param memoryLimit - DuckDB `memory_limit`, e.g. `256MB`.
 * @param work - Uses the connection; its result is returned.
 * @returns Whatever `work` returns.
 * @throws Whatever `work` throws, or DuckDB's error when `memoryLimit` is not a size it reads.
 */
export async function withScratchDuckDb<T>(memoryLimit: string, work: (connection: DuckDBConnection) => Promise<T>): Promise<T> {
  const instance = await DuckDBInstance.create(':memory:', {
    threads: '1',
    memory_limit: memoryLimit,
    temp_directory: '',
    secret_directory: NO_HOST_DIR,
    extension_directory: NO_HOST_DIR,
    allow_persistent_secrets: 'false',
    autoinstall_known_extensions: 'false',
    autoload_known_extensions: 'false',
  });
  try {
    const connection = await instance.connect();
    try {
      // Not a start-up option (it belongs to the ICU extension); the process's TZ is UTC too.
      await connection.run("SET TimeZone = 'UTC'");
      return await work(connection);
    } finally {
      connection.closeSync();
    }
  } finally {
    instance.closeSync();
  }
}

/**
 * Quotes text as a DuckDB string literal. Standard SQL strings have no backslash escapes, so
 * doubling `'` is the whole job.
 *
 * @param text - Any text, including quotes and newlines.
 * @returns The literal, quotes included.
 */
export function sqlString(text: string): string {
  return `'${text.replace(/'/g, "''")}'`;
}

/**
 * Quotes a name as a DuckDB identifier.
 *
 * @param name - Any name, including spaces and quotes.
 * @returns The quoted identifier.
 */
export function sqlIdentifier(name: string): string {
  return `"${name.replace(/"/g, '""')}"`;
}

/**
 * Removes the scratch folder's path from a DuckDB message, so an error shown to the model or
 * the user never names a file on the host.
 *
 * @param message - DuckDB's error text.
 * @param dir - The scratch folder.
 * @param fileLabels - Path → what to call it instead (e.g. the table name).
 * @returns The message with every scratch path replaced.
 */
export function redactScratchPaths(message: string, dir: string, fileLabels: ReadonlyMap<string, string> = new Map()): string {
  let out = message;
  for (const [path, label] of fileLabels) out = out.split(path).join(label);
  return out.split(dir).join('<upload>');
}
