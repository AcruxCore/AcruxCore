import { Queue } from 'bullmq';
import { getQueuePrefix, getRedisConnection } from '../../evaluations/queue/connection';

/** BullMQ queue that turns an uploaded document into embedded chunks. */
export const KB_INGEST_QUEUE = 'kb-ingest';

/** Attempts per document before it is marked `failed`. */
export const KB_INGEST_ATTEMPTS = 3;

/** One document to ingest. */
export interface KbIngestJobData {
  teamId: string;
  documentId: string;
}

let queue: Queue<KbIngestJobData> | null = null;

/** @returns The memoized ingest queue. */
export function getKbIngestQueue(): Queue<KbIngestJobData> {
  queue ??= new Queue<KbIngestJobData>(KB_INGEST_QUEUE, { connection: getRedisConnection(), prefix: getQueuePrefix() });
  return queue;
}

let faultAfter: number | null = null;
let enqueueCalls = 0;

/**
 * Test-only fault injection standing in for Redis dying mid-loop: after `successes` more
 * calls, {@link enqueueIngest} throws. Never call it outside tests.
 *
 * @param successes - Calls that still succeed before every later call throws; `null` turns the fault off.
 */
export function __failIngestEnqueueAfterForTest(successes: number | null): void {
  faultAfter = successes;
  enqueueCalls = 0;
}

let hang = false;

/**
 * Test-only fault injection standing in for an unreachable Redis: while on, {@link enqueueIngest}
 * returns a promise that never settles, as `Queue.add` does when its connection keeps retrying.
 * Never call it outside tests.
 *
 * @param on - True to make every later call hang; false turns it off.
 */
export function __hangIngestEnqueueForTest(on: boolean): void {
  hang = on;
}

/**
 * Queues a document for ingestion with three attempts and exponential backoff. The job id
 * carries a timestamp so a reprocess is never deduplicated against the failed job.
 *
 * @param data - The document to ingest.
 */
export async function enqueueIngest(data: KbIngestJobData): Promise<void> {
  if (faultAfter !== null && enqueueCalls++ >= faultAfter) throw new Error('Redis connection lost (injected by a test)');
  if (hang) return new Promise<void>(() => {});
  await getKbIngestQueue().add('ingest', data, {
    jobId: `doc-${data.documentId}-${Date.now()}`,
    attempts: KB_INGEST_ATTEMPTS,
    backoff: { type: 'exponential', delay: 2000 },
    removeOnComplete: 1000,
    removeOnFail: 1000,
  });
}

/** Closes the queue's handle (test teardown and shutdown). */
export async function closeKbIngestQueue(): Promise<void> {
  if (queue) {
    await queue.close();
    queue = null;
  }
}
