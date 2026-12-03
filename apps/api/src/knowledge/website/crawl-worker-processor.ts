import type { Job } from 'bullmq';
import { perTeamInFlightCap, withTeamSlot } from '../../evaluations/queue';
import { processKbCrawl, processKbCrawlJob } from './crawl.processor';
import { CRAWL_DUE_JOB, KB_CRAWL_QUEUE, type KbCrawlJobData } from './crawl.queue';

/**
 * The processor apps/worker runs on the `kb-crawl` queue. A `crawl` job runs behind a per-team
 * slot ({@link withTeamSlot}): one team crawls at most `perTeamInFlightCap(concurrency)` sites
 * at once, and its other crawls are re-delayed instead of holding a slot, so a team with several
 * slow sites cannot hold every other team's crawls back. The `crawl-due` check belongs to no
 * team and runs ungated.
 *
 * @param concurrency - The worker's concurrency (positive); the per-team cap is half of it, so
 *   the cap separates teams only from a concurrency of 2 up.
 * @param opts - `retryDelayMs`: the re-offer wait before a team's job time is known (tests
 *   shorten it); defaults to withTeamSlot's.
 * @returns A BullMQ processor for `new Worker(KB_CRAWL_QUEUE, …)`.
 */
export function kbCrawlWorkerProcessor(
  concurrency: number,
  opts: { retryDelayMs?: number } = {},
): (job: Job<KbCrawlJobData | Record<string, never>>, token?: string) => Promise<void> {
  const crawl = withTeamSlot(KB_CRAWL_QUEUE, (job: Job<KbCrawlJobData>) => processKbCrawl(job.data), {
    maxPerTeam: perTeamInFlightCap(concurrency),
    retryDelayMs: opts.retryDelayMs,
  });
  return (job, token) => (job.name === CRAWL_DUE_JOB ? processKbCrawlJob(job) : crawl(job as Job<KbCrawlJobData>, token));
}
