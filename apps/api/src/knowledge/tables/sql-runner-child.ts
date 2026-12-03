/**
 * Entry point of a SQL runner child process (forked by `sql-pool.ts`, never imported).
 *
 * It takes one job at a time over IPC, runs it in a fresh in-memory DuckDB, and answers.
 * The parent watches its memory and its deadline and kills it when either is passed; a
 * watchdog thread inside this process enforces the same limits (with a margin) and kills
 * the process when the parent is gone, so a query stays bounded even if the API dies. It
 * starts with a minimal environment (no database URL, no API keys).
 */
import { DuckDBInstance } from '@duckdb/node-api';
import { startRunnerWatchdog } from './runner-watchdog';
import { SqlError, type SqlErrorCode } from './sql-errors';
import type { JobAnswer, JobBody, JobResult, ReadyMessage, SqlJob } from './sql-ipc';
import { runEditJob } from './row-edit-job';
import { runInspectJob, runQueryJob } from './sql-jobs';
import { runXlsxJob } from './xlsx-job';
import { runDocumentJob } from '../ingest/document-job';

/** Longest error text sent to the parent; DuckDB can echo a value of any size into a message. */
const MAX_ERROR_CHARS = 2000;

const watchdog = startRunnerWatchdog();

/** Runs one job; the parent never sends a second before the first is answered. */
async function handle(job: JobBody): Promise<JobResult> {
  switch (job.kind) {
    case 'query':
      return runQueryJob(job);
    case 'inspect':
      return runInspectJob(job);
    case 'edit':
      return runEditJob(job);
    case 'xlsx':
      return runXlsxJob(job);
    case 'document':
      return runDocumentJob(job);
    case 'env':
      return Object.keys(process.env).sort();
    case 'echo':
      return 'x'.repeat(job.chars);
  }
}

/** Cuts an error message to {@link MAX_ERROR_CHARS}, saying so. */
function capped(message: string): string {
  return message.length <= MAX_ERROR_CHARS ? message : `${message.slice(0, MAX_ERROR_CHARS)}… (truncated)`;
}

process.on('message', (message: SqlJob) => {
  watchdog.start(message.watch);
  handle(message)
    .then(
      (result): JobAnswer => ({ id: message.id, ok: true, result }),
      (err: unknown): JobAnswer =>
        err instanceof SqlError
          ? { id: message.id, ok: false, code: err.code as SqlErrorCode, message: capped(err.message) }
          : { id: message.id, ok: false, code: 'INTERNAL', message: capped(err instanceof Error ? err.message : String(err)) },
    )
    .then((answer) => {
      watchdog.end();
      send(answer);
    });
});

// An orphaned runner has nobody to answer; it must not linger. SIGKILL, not process.exit():
// exit stops the watchdog thread first and then waits in DuckDB's teardown for the running
// query, which kept an orphan alive for seconds to minutes. If the main thread is blocked and
// this never fires, the watchdog thread kills the process instead.
process.on('disconnect', () => process.kill(process.pid, 'SIGKILL'));

/** Sends a message to the parent, which is always there while the channel is open. */
function send(message: JobAnswer | ReadyMessage): void {
  process.send?.(message);
}

/** Loads the DuckDB library once so the parent measures a warm idle size, then reports ready. */
async function warmUp(): Promise<void> {
  const instance = await DuckDBInstance.create(':memory:', { threads: '1' });
  const connection = await instance.connect();
  await connection.run('SELECT 1');
  connection.closeSync();
  instance.closeSync();
  send({ ready: true });
}

warmUp().catch((err: unknown) => {
  process.stderr.write(`sql runner failed to start: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
});
