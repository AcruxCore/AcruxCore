import { Worker } from 'node:worker_threads';
import type { JobWatch } from './sql-ipc';

/** How often the watchdog thread checks, in ms. */
const CHECK_EVERY_MS = 200;

/**
 * The watchdog thread's code, plain JS run with `eval` so it needs no TS loader and no file
 * next to the compiled output. Every {@link CHECK_EVERY_MS} it SIGKILLs its own process when
 * the parent has gone (the process was re-parented), when the active job is past its time
 * budget, or when the process's RSS is past the active job's ceiling.
 */
const WATCHDOG_SOURCE = `
const { parentPort, workerData } = require('node:worker_threads');
const { readFileSync } = require('node:fs');
let job = null;
parentPort.on('message', (m) => { job = m; });
const rss = () => {
  try {
    const m = /^VmRSS:\\s+(\\d+)\\s+kB/m.exec(readFileSync('/proc/self/status', 'utf8'));
    return m ? Number(m[1]) * 1024 : null;
  } catch { return null; }
};
setInterval(() => {
  if (process.ppid !== workerData.ppid) process.kill(process.pid, 'SIGKILL');
  if (!job) return;
  if (Date.now() > job.until) process.kill(process.pid, 'SIGKILL');
  const now = job.ceilingBytes > 0 ? rss() : null;
  if (now !== null && now > job.ceilingBytes) process.kill(process.pid, 'SIGKILL');
}, ${CHECK_EVERY_MS});
`;

/** A started watchdog: tell it when a job starts and ends. */
export interface RunnerWatchdog {
  /** Arms the time budget and memory ceiling for the job starting now. */
  start(watch: JobWatch): void;
  /** Disarms them; only the parent check stays on. */
  end(): void;
}

/**
 * Starts the runner's watchdog thread. It runs on its own thread, so it keeps working while
 * DuckDB holds the main thread, and it bounds a runner whose parent died mid-query: the IPC
 * `disconnect` event cannot fire until the main thread is free again.
 *
 * @returns Handles to arm and disarm the per-job limits.
 */
export function startRunnerWatchdog(): RunnerWatchdog {
  const worker = new Worker(WATCHDOG_SOURCE, { eval: true, workerData: { ppid: process.ppid } });
  worker.unref();
  return {
    start: (watch) => worker.postMessage({ until: Date.now() + watch.timeoutMs, ceilingBytes: watch.ceilingBytes }),
    end: () => worker.postMessage(null),
  };
}
