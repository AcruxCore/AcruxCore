import type { Job } from 'bullmq';
import { perTeamInFlightCap, withTeamSlot, type TeamJobProcessor } from '../../evaluations/queue';
import { processKbIngest } from './ingest.processor';
import { KB_INGEST_QUEUE, type KbIngestJobData } from './ingest.queue';

/**
 * The processor apps/worker runs on the `kb-ingest` queue: {@link processKbIngest} behind a
 * per-team slot ({@link withTeamSlot}). Every team's uploads, pushed pages and crawled pages
 * share the queue, and one document can hold a slot for minutes (a large file, a slow
 * embedding endpoint), so without the slot one team's backlog would leave every other team's
 * documents `pending` until it drained. A team runs at most `perTeamInFlightCap(concurrency)`
 * documents at once; its other jobs are re-delayed instead of holding a slot.
 *
 * @param concurrency - The worker's concurrency (positive); the per-team cap is half of it.
 * @param opts - `retryDelayMs`: the re-offer wait before a team's job time is known (tests
 *   shorten it); defaults to withTeamSlot's.
 * @returns A BullMQ processor for `new Worker(KB_INGEST_QUEUE, …)`.
 */
export function kbIngestWorkerProcessor(concurrency: number, opts: { retryDelayMs?: number } = {}): TeamJobProcessor<KbIngestJobData> {
  return withTeamSlot(KB_INGEST_QUEUE, (job: Job<KbIngestJobData>) => processKbIngest(job.data), {
    maxPerTeam: perTeamInFlightCap(concurrency),
    retryDelayMs: opts.retryDelayMs,
  });
}
