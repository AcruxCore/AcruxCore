import { EmbeddingService } from '../../gateway/embeddings/embedding.service';
import { KnowledgeRepository } from '../knowledge.repository';
import { ALLOWED_INDEXING_CALLER } from '../../free-plan/indexing-caller';
import { chunkDocument } from './chunkers';
import type { KbIngestJobData } from './ingest.queue';

const repo = new KnowledgeRepository();
const embeddings = new EmbeddingService();

/** Most times one ingest run chunks a document: the first, plus re-chunks after a settings change mid-run. */
const MAX_SETTINGS_RECHECKS = 3;

/**
 * Ingests one document: `processing`, split with the base's chunking method, embed with the base's model (under the team,
 * with no key scope, like eval runs), then swap the document's chunks for the new ones in one
 * transaction and mark it `ready`. The previous chunks stay searchable until that swap, so a
 * failed re-embed loses nothing.
 *
 * The base's chunk settings and embedding model are re-read just before the swap; if they changed
 * during the run the document is chunked and embedded again with the new ones (at most three runs
 * in all, then the latest result is stored). A move to the team's own key can change the model
 * while a page is being embedded, and its old vectors must not land in the re-indexed base.
 *
 * A document in a tables base is returned untouched (it has no chunks to build).
 *
 * A document or base deleted while the job waited is skipped silently: there is nothing
 * left to ingest into.
 *
 * @param data - The job payload.
 * @throws Any embedding or database failure, unchanged, so BullMQ retries the job. The
 *   worker's failed handler calls {@link markDocumentFailed} after the last attempt.
 */
export async function processKbIngest(data: KbIngestJobData): Promise<void> {
  const doc = await repo.findDocument(data.teamId, data.documentId);
  if (!doc) return;
  const kb = await repo.findById(data.teamId, doc.knowledgeBaseId);
  if (!kb) return;
  // A tables base never uses the ingest queue; if a job for one arrives anyway, leave it untouched.
  if (kb.kind === 'tables') return;

  if (kb.dimensions === null || kb.embeddingModelId === null) {
    throw new Error(`Knowledge base ${kb.id} has no embedding model or dimensions, so it cannot embed documents.`);
  }
  await repo.setDocumentStatus(doc.id, 'processing', { error: null });

  // Every route that queues this job refuses a caller that may not index on a managed model, so
  // the job itself is allowed: it was queued by an allowed caller or by a scheduled crawl.
  let used = kb;
  const embedTexts = async (texts: string[]): Promise<number[][]> =>
    (await embeddings.embed({ teamId: data.teamId, ...ALLOWED_INDEXING_CALLER }, used.embeddingModelId!, texts)).vectors;
  const settingsOf = (b: typeof kb): string => `${b.chunkStrategy}/${b.chunkSize}/${b.chunkOverlap}/${b.embeddingModelId}/${b.dimensions}`;

  // The base's chunk settings and embedding model can change while this run embeds. Re-read them
  // before the swap and redo the work with the new ones, a bounded number of times, so a change is
  // never lost and an old model's vectors never land in a re-indexed base.
  let chunks = await chunkDocument(doc.text, used, embedTexts);
  let vectors = chunks.length ? await embedTexts(chunks.map((c) => c.content)) : [];
  for (let attempt = 1; attempt < MAX_SETTINGS_RECHECKS; attempt++) {
    const latest = await repo.findById(data.teamId, doc.knowledgeBaseId);
    if (!latest || settingsOf(latest) === settingsOf(used)) break;
    if (latest.dimensions === null || latest.embeddingModelId === null) {
      throw new Error(`Knowledge base ${kb.id} has no embedding model or dimensions, so it cannot embed documents.`);
    }
    used = latest;
    chunks = await chunkDocument(doc.text, used, embedTexts);
    vectors = chunks.length ? await embedTexts(chunks.map((c) => c.content)) : [];
  }
  if (vectors.some((v) => v.length !== used.dimensions)) {
    throw new Error(
      `The embedding model returned vectors of size ${vectors[0]?.length}, but this knowledge base stores size ${used.dimensions}.`,
    );
  }

  await repo.replaceChunks(
    doc.id,
    chunks.map((c, i) => ({
      teamId: data.teamId,
      knowledgeBaseId: kb.id,
      documentId: doc.id,
      position: i,
      content: c.content,
      tokenCount: c.tokenCount,
      embedding: vectors[i]!,
    })),
    { chunkCount: chunks.length, indexedHash: doc.contentHash },
  );
}

/**
 * Records a document's terminal ingest failure. Any chunks from an earlier successful
 * ingest stay in place and searchable, so `chunkCount` is left alone.
 *
 * @param teamId - Isolation boundary.
 * @param documentId - The document.
 * @param message - Why the last attempt failed, shown in the dashboard.
 */
export async function markDocumentFailed(teamId: string, documentId: string, message: string): Promise<void> {
  const doc = await repo.findDocument(teamId, documentId);
  if (!doc) return;
  await repo.setDocumentStatus(documentId, 'failed', { error: message.slice(0, 2000) });
}
