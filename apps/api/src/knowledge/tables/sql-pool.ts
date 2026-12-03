import { fork, type ChildProcess } from 'node:child_process';
import { rmSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { parseMemorySize } from './memory-size';
import { readProcessRss } from './process-rss';
import { runnerFolderPrefix, sweepStaleRunnerFolders } from './runner-folders';
import { SqlError } from './sql-errors';
import type { JobAnswer, JobBody, JobResult, ReadyMessage } from './sql-ipc';
import { acquireSqlSlot, maxConcurrency } from './sql-slots';

/** Default for `SQL_MEMORY_LIMIT`: how far above its idle size a runner may grow. */
const DEFAULT_MEMORY_LIMIT = '256MB';

/** How often a busy runner's memory is read, in ms. */
const RSS_POLL_MS = 25;

/**
 * A runner still more than this share of `SQL_MEMORY_LIMIT` above its idle size after a job
 * is replaced, not reused. The C allocator keeps freed memory, so a runner that loaded a
 * 10 MB CSV sits about 100 MB above idle afterwards; half the limit keeps such a runner and
 * still bounds what four idle runners hold.
 */
const RECYCLE_SHARE = 0.5;

/**
 * Largest answer the parent accepts from a runner, as JSON characters. The runner already cuts
 * cells, pages and error text well below this; this is the parent's own guard.
 */
const MAX_IPC_MESSAGE_CHARS = 4 * 1024 * 1024;

/** Extra time the runner's own watchdog allows past the parent's deadline, in ms. */
const WATCHDOG_GRACE_MS = 1000;

/** The runner's own memory ceiling sits this share of the limit above the parent's. */
const WATCHDOG_CEILING_MARGIN = 0.25;

/** Longest a new runner may take to load DuckDB and report ready, in ms. */
const START_TIMEOUT_MS = 30_000;

/** A job's input files, written by the parent into the runner's folder. */
export type JobFile = { name: string; content: string | Buffer };

/** One long-lived child process that runs SQL jobs one at a time. */
type Runner = {
  child: ChildProcess;
  /** The runner's own temp folder: its HOME and TMPDIR, and the parent for job folders. */
  root: string;
  /** Resident memory right after start-up, in bytes (0 when it cannot be read). */
  idleRss: number;
  /** Set once killed or exited: the runner must never be handed another job. */
  retired: boolean;
};

/** Runners waiting for work. */
const idle: Runner[] = [];

/** Every live runner, idle or busy, so {@link shutdownSqlPool} can reach them all. */
const live = new Set<Runner>();

/** Pairs each job with its answer. */
let nextJobId = 1;

/** Set once the "no /proc" warning has been printed. */
let warnedNoProc = false;

/** The one-time pool start-up (stale-folder sweep, exit hook), shared by every spawn. */
let started: Promise<void> | undefined;

/**
 * Runs once per API process before the first runner starts: removes runner folders stranded
 * by API processes that died, and registers an exit hook that kills every runner and deletes
 * its folder synchronously, so a clean API exit leaves nothing in the temp folder.
 */
function ensurePoolStarted(): Promise<void> {
  started ??= (async () => {
    await sweepStaleRunnerFolders();
    process.once('exit', () => {
      for (const runner of live) {
        kill(runner);
        rmSync(runner.root, { recursive: true, force: true });
      }
    });
  })();
  return started;
}

/** The runner script and how to start it: compiled JS in production, TS through tsx in tests. */
function runnerEntry(): { file: string; execArgv: string[] } {
  const ext = extname(__filename);
  const file = join(__dirname, `sql-runner-child${ext}`);
  return { file, execArgv: ext === '.ts' ? ['--require', require.resolve('tsx/cjs')] : [] };
}

/** Lets an idle runner sit without keeping the parent process alive. */
function setHeld(runner: Runner, held: boolean): void {
  if (held) {
    runner.child.ref();
    runner.child.channel?.ref();
  } else {
    runner.child.unref();
    runner.child.channel?.unref();
  }
}

/**
 * Starts a runner with a minimal environment: PATH, HOME and TMPDIR pointing at its own temp
 * folder, and TZ=UTC. No database URL, API key or other secret reaches it.
 */
async function spawnRunner(): Promise<Runner> {
  await ensurePoolStarted();
  const root = await mkdtemp(runnerFolderPrefix());
  const { file, execArgv } = runnerEntry();
  const child = fork(file, [], {
    execArgv,
    cwd: root,
    env: { PATH: process.env.PATH ?? '/usr/local/bin:/usr/bin:/bin', HOME: root, TMPDIR: root, TZ: 'UTC' },
    stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
  });
  const runner: Runner = { child, root, idleRss: 0, retired: false };
  live.add(runner);
  child.once('exit', () => {
    runner.retired = true;
    live.delete(runner);
    const at = idle.indexOf(runner);
    if (at !== -1) idle.splice(at, 1);
    void rm(root, { recursive: true, force: true });
  });

  try {
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('The SQL runner did not start in time.')), START_TIMEOUT_MS);
      const onMessage = (message: ReadyMessage): void => {
        if (!message.ready) return;
        cleanup();
        resolve();
      };
      const onExit = (code: number | null): void => {
        cleanup();
        reject(new Error(`The SQL runner exited during start-up (code ${code}).`));
      };
      const cleanup = (): void => {
        clearTimeout(timer);
        child.off('message', onMessage);
        child.off('exit', onExit);
      };
      child.on('message', onMessage);
      child.once('exit', onExit);
    });
  } catch (err) {
    child.kill('SIGKILL');
    throw err;
  }

  const rss = child.pid === undefined ? null : readProcessRss(child.pid);
  if (rss === null && !warnedNoProc) {
    warnedNoProc = true;
    process.emitWarning('Cannot read SQL runner memory from /proc; SQL_MEMORY_LIMIT is only a soft DuckDB limit here.');
  }
  runner.idleRss = rss ?? 0;
  return runner;
}

/** Kills a runner now; its folder is removed when it has exited. */
function kill(runner: Runner): void {
  runner.retired = true;
  if (runner.child.exitCode === null && runner.child.signalCode === null) runner.child.kill('SIGKILL');
}

/**
 * Sends one job and waits for its answer, polling the runner's memory and killing it when it
 * passes `ceilingBytes` or when `timeoutMs` runs out.
 */
function execute(runner: Runner, job: JobBody, timeoutMs: number, ceilingBytes: number, limitBytes: number): Promise<JobResult> {
  const id = nextJobId++;
  return new Promise<JobResult>((resolve, reject) => {
    let settled = false;
    const finish = (outcome: () => void): void => {
      if (settled) return;
      settled = true;
      clearTimeout(deadline);
      clearInterval(poll);
      runner.child.off('message', onMessage);
      runner.child.off('exit', onExit);
      outcome();
    };
    const onMessage = (message: JobAnswer): void => {
      if (message.id !== id) return;
      if (JSON.stringify(message).length > MAX_IPC_MESSAGE_CHARS) {
        finish(() => reject(new SqlError('SQL_ERROR', 'The query result was too large to return. Select fewer or narrower columns.')));
        return;
      }
      finish(() => {
        if (message.ok) resolve(message.result);
        else if (message.code === 'INTERNAL') reject(new Error(`SQL runner failed: ${message.message}`));
        else reject(new SqlError(message.code, message.message));
      });
    };
    const onExit = (): void => {
      finish(() => reject(new SqlError('SQL_ERROR', 'The query stopped the SQL runner unexpectedly.')));
    };
    const deadline = setTimeout(() => {
      kill(runner);
      finish(() => reject(new SqlError('SQL_TIMEOUT', 'The query took too long and was stopped. Narrow it or aggregate first.')));
    }, timeoutMs);
    const poll = setInterval(() => {
      const rss = runner.child.pid === undefined ? null : readProcessRss(runner.child.pid);
      if (rss !== null && rss > ceilingBytes) {
        kill(runner);
        finish(() => reject(new SqlError('SQL_TOO_LARGE', 'The query used more than the memory limit. Narrow it or aggregate first.')));
      }
    }, RSS_POLL_MS);
    runner.child.on('message', onMessage);
    runner.child.once('exit', onExit);
    const watch = {
      timeoutMs: timeoutMs + WATCHDOG_GRACE_MS,
      ceilingBytes: runner.idleRss > 0 ? ceilingBytes + limitBytes * WATCHDOG_CEILING_MARGIN : 0,
    };
    runner.child.send({ ...job, id, watch }, (err) => {
      if (!err) return;
      kill(runner);
      finish(() => reject(new SqlError('SQL_ERROR', 'The SQL runner could not take the query.')));
    });
  });
}

/**
 * Options for one pooled job. `files` may be a loader: it is called only once the job holds a
 * slot, so a caller waiting in the queue holds none of the file contents.
 */
export type PoolJobOptions = {
  /** The team the job runs for; it counts against that team's share of the slots. */
  teamId: string;
  timeoutMs: number;
  slotWaitMs: number;
  files?: JobFile[] | (() => Promise<JobFile[]>);
};

/** Writes the job's files into `dir` and returns their full paths, in order. */
async function writeJobFiles(dir: string, files: PoolJobOptions['files']): Promise<string[]> {
  const list = typeof files === 'function' ? await files() : (files ?? []);
  const paths = list.map((f) => join(dir, f.name));
  await Promise.all(list.map((f, i) => writeFile(paths[i], f.content)));
  return paths;
}

/**
 * Runs one job in a pooled SQL runner process. Waits for one of `SQL_MAX_CONCURRENCY` slots
 * within the team's share (see `acquireSqlSlot`; at most `SQL_MAX_QUEUE` callers wait), then loads the job's files when `files` is a
 * loader, takes an idle runner (or starts one, which also replaces any that were killed), writes the
 * job's files into a fresh folder inside the runner's own temp folder, and runs the job
 * there. The runner is SIGKILLed when its memory passes its idle size plus
 * `SQL_MEMORY_LIMIT` (default `256MB`, read now) or when `timeoutMs` runs out. A runner that
 * stays large after a job is replaced. The job folder is removed whatever happened.
 *
 * @param build - Makes the job from its folder and the written files' full paths (same order as `files`).
 * @param opts - The caller's team, time limit, slot wait and input files (or a loader for them).
 * @returns The child's answer.
 * @throws {SqlError} 503 `SQL_BUSY` (queue full, or no slot in time), 408 `SQL_TIMEOUT` (killed at the
 *   deadline), 400 `SQL_TOO_LARGE` (killed over the memory ceiling), or the job's own
 *   `SqlError`; a plain `Error` when the runner cannot start or fails internally, or when
 *   `SQL_MEMORY_LIMIT` is not a size; whatever the `files` loader throws.
 */
export async function runPooledJob(
  build: (dir: string, paths: string[], memoryLimit: string) => JobBody,
  opts: PoolJobOptions,
): Promise<JobResult> {
  return (await runPooledJobCollecting(build, opts, async () => undefined)).result;
}

/**
 * {@link runPooledJob} for a job that leaves files in its folder: `collect` runs after the
 * job succeeded and before the folder is removed, so the parent can read them back (a CSV can
 * be larger than the parent accepts over IPC).
 *
 * @param build - As for {@link runPooledJob}.
 * @param opts - As for {@link runPooledJob}.
 * @param collect - Reads what it needs from the job folder; not called when the job failed.
 * @returns The child's answer and whatever `collect` returned.
 * @throws As {@link runPooledJob}, or whatever `collect` throws.
 */
export async function runPooledJobCollecting<T>(
  build: (dir: string, paths: string[], memoryLimit: string) => JobBody,
  opts: PoolJobOptions,
  collect: (dir: string, result: JobResult) => Promise<T>,
): Promise<{ result: JobResult; collected: T }> {
  const memoryLimit = process.env.SQL_MEMORY_LIMIT || DEFAULT_MEMORY_LIMIT;
  const limitBytes = parseMemorySize(memoryLimit);

  const release = await acquireSqlSlot(opts.teamId, opts.slotWaitMs);
  let runner: Runner | undefined;
  let dir: string | undefined;
  try {
    runner = idle.pop() ?? (await spawnRunner());
    setHeld(runner, true);
    dir = await mkdtemp(join(runner.root, 'job-'));
    const jobDir = dir;
    // Loaded only now, while holding a slot; nothing keeps the contents once they are on disk.
    const paths = await writeJobFiles(jobDir, opts.files);
    const result = await execute(runner, build(dir, paths, memoryLimit), opts.timeoutMs, runner.idleRss + limitBytes, limitBytes);
    return { result, collected: await collect(jobDir, result) };
  } finally {
    try {
      if (dir) await rm(dir, { recursive: true, force: true });
    } finally {
      if (runner) park(runner, limitBytes);
      release();
    }
  }
}

/** Puts a healthy runner back in the idle list, or retires it when it stayed large. */
function park(runner: Runner, limitBytes: number): void {
  if (runner.retired) return;
  const rss = runner.child.pid === undefined ? null : readProcessRss(runner.child.pid);
  const bloated = rss !== null && runner.idleRss > 0 && rss > runner.idleRss + limitBytes * RECYCLE_SHARE;
  if (bloated || idle.length >= maxConcurrency()) {
    kill(runner);
    return;
  }
  setHeld(runner, false);
  idle.push(runner);
}

/**
 * Test-only: the names of a runner's environment variables, to prove no secret reaches it.
 *
 * @returns The sorted variable names.
 */
export async function sqlRunnerEnvKeys(): Promise<string[]> {
  return (await runPooledJob(() => ({ kind: 'env' }), { teamId: 'sql-runner-env-probe', timeoutMs: 10_000, slotWaitMs: 10_000 })) as string[];
}

/**
 * Test-only: the pids of the live runners.
 *
 * @returns One pid per running runner process.
 */
export function sqlRunnerPids(): number[] {
  return [...live].map((r) => r.child.pid).filter((pid): pid is number => pid !== undefined);
}

/**
 * Kills every runner and waits for them to exit. For test teardown and graceful shutdown;
 * the pool starts new runners if used again.
 *
 * @returns When every runner has exited.
 */
export async function shutdownSqlPool(): Promise<void> {
  const exits = [...live].map(
    (runner) =>
      new Promise<void>((resolve) => {
        if (runner.child.exitCode !== null || runner.child.signalCode !== null) return resolve();
        runner.child.once('exit', () => resolve());
        // An idle runner is unref'd; hold it so this wait keeps the process alive until it exits.
        setHeld(runner, true);
        kill(runner);
      }),
  );
  idle.length = 0;
  await Promise.all(exits);
}
