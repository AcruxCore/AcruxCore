import { Queue } from 'bullmq';
import { getQueuePrefix, getRedisConnection } from '../queue/connection';

/** Queue name for the stale-run sweep schedule. */
export const STALE_RUNS_QUEUE = 'eval-stale-runs';

/** Job name of the repeatable sweep job. */
export const REAP_STALE_RUNS_JOB = 'reap-stale-runs';

/**
 * Job name of the repeatable sweep that fails server-side agent runs a crashed or restarted
 * process left `running`. A job of its own, so `EVAL_STALE_RUN_REAPER_ENABLED=false` (which
 * only concerns eval runs) never leaves agent runs `running` forever, and a failing eval
 * sweep never skips it.
 */
export const REAP_STALE_AGENT_RUNS_JOB = 'reap-stale-agent-runs';

/**
 * Job name of the repeatable sweep that ends live chats: waiting ones past their wait limit or
 * whose visitor left, and taken ones idle for 30 minutes. Runs every 10 seconds, always.
 */
export const LIVE_CHAT_SWEEP_JOB = 'live-chat-sweep';

/**
 * The sweep job's payload. Empty by design: the cutoff is computed from the moment
 * the job runs, so nothing can go stale while a job waits in the queue.
 */
export type StaleRunsJobData = Record<string, never>;

let staleRunsQueue: Queue<StaleRunsJobData> | null = null;

/**
 * Get a memoized BullMQ Queue for the stale-run sweep schedule.
 *
 * @returns A singleton `Queue<StaleRunsJobData>` on the shared Redis connection.
 */
export function getStaleRunsQueue(): Queue<StaleRunsJobData> {
  if (!staleRunsQueue) {
    staleRunsQueue = new Queue<StaleRunsJobData>(STALE_RUNS_QUEUE, {
      connection: getRedisConnection(),
      prefix: getQueuePrefix(),
    });
  }
  return staleRunsQueue;
}

/**
 * Closes the stale-run queue if one was created, and forgets it. Test teardown only.
 */
export async function closeStaleRunsQueue(): Promise<void> {
  if (!staleRunsQueue) return;
  const q = staleRunsQueue;
  staleRunsQueue = null;
  try {
    await q.close();
  } catch {
    // Already closed by a suite's own afterAll.
  }
}

/**
 * Registers the stale-run sweep repeatable jobs: the eval-run sweep (or removes it), and
 * always the abandoned agent-run sweep, both on `config.cron`, and always the live chat sweep (every 10 s).
 *
 * Existing entries for these job names are removed first, on every boot, for the
 * same reasons as `registerRetentionSchedule`: BullMQ keys a repeatable job by
 * name plus pattern, so a changed cron would otherwise leave the old schedule
 * running, and removing first is what makes `enabled: false` a real kill switch.
 * Call it before starting a Worker on `STALE_RUNS_QUEUE`, and await it.
 *
 * @param config - Whether the eval-run sweep is enabled, and the cron pattern of both.
 * @returns Whether the eval-run sweep is now registered. The agent-run sweep always is.
 * @throws {Error} When BullMQ rejects the cron pattern.
 */
export async function registerStaleRunSchedule(config: { enabled: boolean; cron: string }): Promise<boolean> {
  const queue = getStaleRunsQueue();

  for (const entry of await queue.getRepeatableJobs()) {
    if (entry.name === REAP_STALE_RUNS_JOB || entry.name === REAP_STALE_AGENT_RUNS_JOB || entry.name === LIVE_CHAT_SWEEP_JOB) {
      await queue.removeRepeatableByKey(entry.key);
    }
  }

  const repeat = { repeat: { pattern: config.cron, tz: 'UTC' }, removeOnComplete: 20, removeOnFail: 20 };
  await queue.add(REAP_STALE_AGENT_RUNS_JOB, {} as StaleRunsJobData, repeat);
  // Not on `config.cron`: a visitor waits on this, so it runs every 10 seconds regardless.
  await queue.add(LIVE_CHAT_SWEEP_JOB, {} as StaleRunsJobData, { repeat: { every: 10_000 }, removeOnComplete: 20, removeOnFail: 20 });
  if (!config.enabled) return false;

  await queue.add(REAP_STALE_RUNS_JOB, {} as StaleRunsJobData, repeat);

  return true;
}
