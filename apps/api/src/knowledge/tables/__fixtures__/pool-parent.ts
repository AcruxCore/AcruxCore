/**
 * A stand-in API process for `sql-sandbox.test.ts`, run as its own Node process.
 *
 * - `orphan`: starts a long query, prints `RUNNERS <pids>` and `PARENT <pid>`, and waits to
 *   be SIGKILLed by the test, which then checks the runner does not outlive it.
 * - `shutdown`: runs one query, then awaits `shutdownSqlPool()` with nothing else holding
 *   the event loop, and prints `SHUTDOWN_DONE` when it resolves.
 * - `exit`: runs one query and simply ends, leaving its idle runner to the exit hook.
 */
import { runSandboxedSql, shutdownSqlPool } from '../index';
import { sqlRunnerPids } from '../sql-pool';

const mode = process.argv[2];
const TEAM = 'pool-parent-team';
const csv = `id,secret\n${Array.from({ length: 1000 }, (_, i) => `${i},TENANT-SECRET-${i}`).join('\n')}\n`;
const tables = [{ name: 'orders', csv, columns: [{ name: 'id', type: 'BIGINT' }, { name: 'secret', type: 'VARCHAR' }] }];

async function main(): Promise<void> {
  if (mode === 'orphan') {
    setTimeout(() => {
      process.stdout.write(`RUNNERS ${sqlRunnerPids().join(',')}\nPARENT ${process.pid}\n`);
    }, 1000);
    await runSandboxedSql(TEAM, tables, 'SELECT sum(a.range * b.range) AS s FROM range(200000) a, range(200000) b', { timeoutMs: 120_000 });
  } else if (mode === 'shutdown') {
    await runSandboxedSql(TEAM, tables, 'SELECT count(*) FROM orders');
    await shutdownSqlPool();
    process.stdout.write('SHUTDOWN_DONE\n');
  } else if (mode === 'exit') {
    await runSandboxedSql(TEAM, tables, 'SELECT count(*) FROM orders');
    process.stdout.write('QUERY_DONE\n');
  }
}

void main();
