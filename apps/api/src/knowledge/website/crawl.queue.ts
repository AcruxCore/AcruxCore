import { Queue } from 'bullmq';
import { getQueuePrefix, getRedisConnection } from '../../evaluations/queue/connection';

/** BullMQ queue that crawls a base's sitemap, and runs the schedule that queues due refreshes. */
export const KB_CRAWL_QUEUE = 'kb-crawl';
/** Job name: crawl one sitemap. */
export const CRAWL_JOB = 'crawl';
/** Job name: queue every sitemap whose refresh is due (repeatable). */
export const CRAWL_DUE_JOB = 'crawl-due';
/** When the due check runs, in UTC: every 15 minutes. */
export const CRAWL_DUE_CRON = '*/15 * * * *';

/** How long a request waits for the queue to take a job before giving up (Redis down). */
const ENQUEUE_TIMEOUT_MS = 5_000;

/** One sitemap to crawl. Whether it is full is read from the row when the job starts. */
export interface KbCrawlJobData {
  teamId: string;
  sitemapId: string;
}

let queue: Queue<KbCrawlJobData | Record<string, never>> | null = null;

/** @returns The memoized crawl queue. */
export function getKbCrawlQueue(): Queue<KbCrawlJobData | Record<string, never>> {
  queue ??= new Queue(KB_CRAWL_QUEUE, { connection: getRedisConnection(), prefix: getQueuePrefix() });
  return queue;
}

/**
 * Queues a crawl. The job id carries a timestamp, so a request is never merged into a job that
 * already ran; two jobs for one sitemap are harmless, because only the one that moves it from
 * `queued` to `running` crawls. When the queue does not take the job within 5 seconds (Redis
 * down) the error is logged, not thrown: the sitemap stays `queued`, and the due check queues it
 * again once it has waited two hours.
 *
 * @param data - The sitemap to crawl.
 * @returns True when the queue took the job.
 */
export async function enqueueCrawl(data: KbCrawlJobData): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  try {
    await Promise.race([
      getKbCrawlQueue().add(CRAWL_JOB, data, {
        jobId: `crawl-${data.sitemapId}-${Date.now()}`,
        removeOnComplete: 200,
        removeOnFail: 200,
      }),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`the queue did not answer within ${ENQUEUE_TIMEOUT_MS} ms`)), ENQUEUE_TIMEOUT_MS);
      }),
    ]);
    return true;
  } catch (err) {
    console.error(`[kb-crawl] could not queue sitemap ${data.sitemapId}; the due check will retry`, err);
    return false;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Registers the repeatable due check, replacing any earlier registration so a changed cron
 * never leaves two schedules.
 */
export async function registerCrawlSchedule(): Promise<void> {
  const q = getKbCrawlQueue();
  for (const entry of await q.getRepeatableJobs()) {
    if (entry.name === CRAWL_DUE_JOB) await q.removeRepeatableByKey(entry.key);
  }
  await q.add(CRAWL_DUE_JOB, {}, { repeat: { pattern: CRAWL_DUE_CRON, tz: 'UTC' }, removeOnComplete: 20, removeOnFail: 20 });
}

/** Closes the queue's handle (test teardown and shutdown). */
export async function closeKbCrawlQueue(): Promise<void> {
  if (queue) {
    await queue.close();
    queue = null;
  }
}
