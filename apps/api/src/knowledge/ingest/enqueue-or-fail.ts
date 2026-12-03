import type { KnowledgeDocument } from '@prisma/client';
import type { KnowledgeRepository } from '../knowledge.repository';
import { enqueueIngest } from './ingest.queue';

/** Stored on a document whose ingest job could not be queued. */
export const KB_QUEUE_FAILED_MESSAGE = 'Could not queue this document for processing. Reprocess it to try again.';

/**
 * How long {@link enqueueOrFail} waits for the queue to take a job. The queue's Redis connection
 * retries forever (`maxRetriesPerRequest: null`, which the workers need), so with Redis down an
 * add never settles; past this the job counts as not queued. An add that lands later only lets
 * the worker turn the failed document ready.
 */
export const KB_ENQUEUE_TIMEOUT_MS = 5_000;

/**
 * How long a `pending` or `processing` document may go without an update before reprocess
 * accepts it: long enough for a slow embedding run, short enough that a lost job is not forever.
 */
export const KB_INGEST_STALE_MINUTES = 15;

/**
 * Queues one document that is already `pending`. If the queue refuses it, or does not take it
 * within {@link KB_ENQUEUE_TIMEOUT_MS} (Redis down), the document goes to `failed` with
 * {@link KB_QUEUE_FAILED_MESSAGE} so it can be reprocessed instead of waiting for a job that
 * does not exist. The failure is logged, not rethrown, so
 * the caller's own work (saved settings, stored uploads) still answers as success.
 *
 * @param repo - Repository used to mark the document failed.
 * @param teamId - Isolation boundary.
 * @param documentId - A document this team owns, already `pending`.
 * @returns The failed row when it could not be queued, otherwise `null`.
 * @throws {Error} Only when marking the document failed itself fails (database down).
 */
export async function enqueueOrFail(
  repo: Pick<KnowledgeRepository, 'setDocumentStatus'>,
  teamId: string,
  documentId: string,
): Promise<Omit<KnowledgeDocument, 'text'> | null> {
  try {
    await addWithin(teamId, documentId);
    return null;
  } catch (err) {
    console.error(`[knowledge-ingest] could not queue document ${documentId}`, err);
    return repo.setDocumentStatus(documentId, 'failed', { error: KB_QUEUE_FAILED_MESSAGE });
  }
}

/**
 * Queues several documents that are already `pending`, one after another. The first add the
 * queue refuses or does not take within {@link KB_ENQUEUE_TIMEOUT_MS} ends the attempt: that
 * document and every one not yet queued are marked `failed` with {@link KB_QUEUE_FAILED_MESSAGE}
 * in one update, without calling the queue again. So with Redis down a request waits one
 * timeout, not one per document. Logged, not rethrown, as for {@link enqueueOrFail}.
 *
 * @param repo - Repository used to mark the documents failed.
 * @param teamId - Isolation boundary.
 * @param documentIds - Documents this team owns, already `pending`, in queueing order.
 * @returns The failed rows by id; empty when every document was queued.
 * @throws {Error} Only when marking the documents failed itself fails (database down).
 */
export async function enqueueManyOrFail(
  repo: Pick<KnowledgeRepository, 'failDocuments'>,
  teamId: string,
  documentIds: string[],
): Promise<Map<string, Omit<KnowledgeDocument, 'text'>>> {
  for (let i = 0; i < documentIds.length; i++) {
    try {
      await addWithin(teamId, documentIds[i]!);
    } catch (err) {
      const rest = documentIds.slice(i);
      console.error(`[knowledge-ingest] could not queue document ${documentIds[i]}; failing it and ${rest.length - 1} more`, err);
      return new Map((await repo.failDocuments(rest, KB_QUEUE_FAILED_MESSAGE)).map((r) => [r.id, r]));
    }
  }
  return new Map();
}

// One queue add, rejected when the queue has not taken it within KB_ENQUEUE_TIMEOUT_MS.
async function addWithin(teamId: string, documentId: string): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  try {
    await Promise.race([
      enqueueIngest({ teamId, documentId }),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`the queue did not answer within ${KB_ENQUEUE_TIMEOUT_MS} ms`)), KB_ENQUEUE_TIMEOUT_MS);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
