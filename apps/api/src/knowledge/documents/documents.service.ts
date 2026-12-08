import { createHash } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import { AppError, ConflictError, NotFoundError } from '../../shared/errors';
import { audit } from '../../shared/audit';
import prisma from '../../shared/db/client';
import { EmbeddingService } from '../../gateway/embeddings/embedding.service';
import { KnowledgeRepository } from '../knowledge.repository';
import { assertDocumentsBase } from '../knowledge-kind';
import { assertWithinAllowance, freePdfPageCap } from '../../free-plan/content-allowance';
import { holdsAllowance } from '../../free-plan/holds-allowance';
import { assertMayIndex, type IndexingCaller } from '../../free-plan/indexing-caller';
import { TablesService } from '../tables/tables.service';
import { enqueueManyOrFail, enqueueOrFail, KB_INGEST_STALE_MINUTES } from '../ingest/enqueue-or-fail';
import { extensionOf, extractText, SUPPORTED_TYPES } from '../ingest/extract-text';
import { countTokens } from '../ingest/text-splitter';
import { stripNul } from '../ingest/strip-nul';
import type { ChunkRow } from '../knowledge.types';
import {
  toDocumentDto,
  type IncomingDocument,
  type KnowledgeDocumentDto,
  type KnowledgeDocumentWithText,
  type UpdateDocumentDto,
} from './documents.types';

/**
 * Documents inside a knowledge base: add (extract text now, chunk and embed in the
 * `kb-ingest` worker), list, delete and reprocess.
 */
export class DocumentsService {
  constructor(
    private readonly repo = new KnowledgeRepository(),
    private readonly embeddings = new EmbeddingService(),
    private readonly tables = new TablesService(repo),
  ) {}

  /**
   * Into a tables base the files are CSVs or Excel workbooks and become `ready` tables with no ingest job (see
   * {@link TablesService.addTableFiles}). Into a documents base: extracts every file's text,
   * then stores them all as `pending` and queues each for ingestion. Extraction runs before anything is stored, so one bad file in a batch
   * stores none of them. NUL characters are dropped from every text (Postgres cannot store them).
   *
   * @param teamId - Isolation boundary.
   * @param userId - Uploader, or null for an API-key caller.
   * @param kbId - Target base.
   * @param files - Uploaded files or pasted text, at least one.
   * @param caller - Who asked: a documents base on a managed (free) model needs an allowed caller.
   * @returns The stored documents, in input order.
   * @throws {NotFoundError} The base is not this team's.
   * @throws {ValidationError} An unsupported file type (`.csv` and `.xlsx` belong in a tables base) or unreadable PDF.
   * @throws {AppError} 403 `FREE_PLAN_LIMIT` when a free-plan team would pass its document limit, or a PDF is
   *   longer than its page cap; nothing is stored.
   * @throws {AppError} 400 `NO_TEXT_EXTRACTED` when a file has no text (an empty file,
   *   or a scanned PDF with no text layer).
   * @throws {ForbiddenError} 403 `FREE_MODEL_NOT_ALLOWED` when the base is on a managed (free) model and the
   *   caller may not index on it (an API key); nothing is stored or queued.
   */
  async add(teamId: string, userId: string | null, kbId: string, files: IncomingDocument[], caller: IndexingCaller): Promise<KnowledgeDocumentDto[]> {
    const kb = await this.loadBase(teamId, kbId);
    if (kb.kind === 'tables') return this.tables.addTableFiles(teamId, userId, kb, files);
    assertMayIndex(caller, kb.embeddingModel);
    await assertWithinAllowance(teamId, 'documents', files.length, kbId);
    const pdfCap = await freePdfPageCap(teamId, kbId);
    const prepared = [];
    for (const f of files) {
      const ext = extensionOf(f.filename);
      const text = stripNul(f.text !== undefined ? f.text : await extractText(teamId, f.filename, f.buffer!, pdfCap));
      if (text.trim() === '') {
        throw new AppError(
          `No text found in "${f.filename}". A scanned PDF has no text layer; export it with text, or paste the text instead.`,
          400,
          'NO_TEXT_EXTRACTED',
        );
      }
      prepared.push({
        teamId,
        knowledgeBaseId: kbId,
        filename: f.filename,
        mimeType: SUPPORTED_TYPES[ext] ?? 'text/plain',
        sizeBytes: f.sizeBytes,
        text,
        contentHash: createHash('sha256').update(text).digest('hex'),
        createdBy: userId,
      });
    }
    const rows = await this.repo.createDocuments(prepared);
    const failed = await enqueueManyOrFail(this.repo, teamId, rows.map((r) => r.id));
    return rows.map((row) => toDocumentDto(failed.get(row.id) ?? row));
  }

  /**
   * Stores the text of a web page the team scraped itself, keyed by its URL: a new document, or
   * the one with that URL replaced (whatever added it, the crawler included). The document
   * becomes a `push` document, which a crawl never fetches or overwrites. New or changed text is
   * queued for ingestion; the same text again on a `ready` document changes nothing. NUL
   * characters are dropped from the text first.
   *
   * @param userId - The editor, or null for an API-key caller.
   * @param page - The URL, the text, and a name; an existing document keeps its name when none
   *   is sent, a new one is named after the URL.
   * @param caller - Who asked: a base on a managed (free) model needs an allowed caller.
   * @returns The document and whether it was created.
   * @throws {NotFoundError} The base is not this team's.
   * @throws {AppError} 400 `KB_KIND_MISMATCH` for a tables base; 400 `NO_TEXT_EXTRACTED` for empty text.
   * @throws {AppError} 403 `FREE_PLAN_LIMIT` when a new page, or new text for a page that failed with no
   *   chunks, would take a free-plan team past its page limit.
   * @throws {ConflictError} 409 `DOCUMENT_BUSY` while that document is `pending` or `processing`.
   * @throws {ForbiddenError} 403 `FREE_MODEL_NOT_ALLOWED` when the base is on a managed (free) model and the
   *   caller may not index on it (an API key); nothing is stored or queued.
   */
  async push(
    teamId: string,
    userId: string | null,
    kbId: string,
    page: { sourceUrl: string; text: string; filename?: string },
    caller: IndexingCaller,
  ): Promise<{ document: KnowledgeDocumentDto; created: boolean }> {
    assertMayIndex(caller, assertDocumentsBase(await this.loadBase(teamId, kbId), 'Sending a page').embeddingModel);
    page = { ...page, text: stripNul(page.text) };
    if (page.text.trim() === '') throw new AppError('The text is empty. Send the page text to index.', 400, 'NO_TEXT_EXTRACTED');
    const contentHash = createHash('sha256').update(page.text).digest('hex');
    const existing = await this.repo.findDocumentBySourceUrl(kbId, page.sourceUrl);
    if (!existing) {
      await assertWithinAllowance(teamId, 'websitePages', 1, kbId);
      const created = await this.repo.createPushedDocument({
        teamId,
        knowledgeBaseId: kbId,
        source: 'push',
        sourceUrl: page.sourceUrl,
        filename: (page.filename ?? page.sourceUrl).slice(0, 255),
        mimeType: 'text/markdown',
        sizeBytes: Buffer.byteLength(page.text),
        text: page.text,
        contentHash,
        createdBy: userId,
      });
      if (!created) return this.push(teamId, userId, kbId, page, caller); // another request created it first
      return { document: toDocumentDto((await enqueueOrFail(this.repo, teamId, created.id)) ?? created), created: true };
    }
    this.assertIdle(existing.status);
    const changed = existing.contentHash !== contentHash || existing.status !== 'ready';
    // A page that failed with no chunks holds no allowance, so indexing it now takes one.
    if (changed && !holdsAllowance(existing)) await assertWithinAllowance(teamId, 'websitePages', 1, kbId);
    const data: Prisma.KnowledgeDocumentUncheckedUpdateInput = { source: 'push' };
    if (page.filename !== undefined) data.filename = page.filename;
    if (changed) Object.assign(data, { text: page.text, contentHash, sizeBytes: Buffer.byteLength(page.text), mimeType: 'text/markdown', status: 'pending', error: null });
    const row = await this.repo.updateDocumentIfIdle(existing.id, data);
    if (!row) throw this.busy('pending');
    return { document: toDocumentDto(changed ? ((await enqueueOrFail(this.repo, teamId, existing.id)) ?? row) : row), created: false };
  }

  /**
   * @param teamId - Isolation boundary.
   * @param kbId - Base id.
   * @returns `{ data }`, newest first.
   * @throws {NotFoundError} The base is not this team's.
   */
  async list(teamId: string, kbId: string): Promise<{ data: KnowledgeDocumentDto[] }> {
    await this.assertBase(teamId, kbId);
    return { data: (await this.repo.listDocuments(kbId)).map(toDocumentDto) };
  }

  /**
   * Deletes a document and its chunks.
   *
   * @throws {NotFoundError} The base or document is not this team's, or the document is in another base.
   */
  async remove(teamId: string, kbId: string, docId: string): Promise<void> {
    await this.loadDocument(teamId, kbId, docId);
    await this.repo.deleteDocument(docId);
  }

  /**
   * Re-queues a failed document, or one that has sat `pending` or `processing` for more than
   * {@link KB_INGEST_STALE_MINUTES} minutes (a crash between marking and queueing, or a lost job).
   * The status check and the move to `pending` are one conditional update, so of two clicks at
   * once only one queues a job; the other gets the 409.
   *
   * @returns The document, now `pending` (or `failed` again if the queue refused it).
   * @throws {NotFoundError} As for {@link remove}.
   * @throws {ConflictError} 409 `DOCUMENT_NOT_FAILED` for a `ready` document, a `needs_content` page (the
   *   message says to send its text), or a `pending`/`processing` one updated within the last
   *   {@link KB_INGEST_STALE_MINUTES} minutes (the message says when to retry).
   * @throws {AppError} 400 `KB_KIND_MISMATCH` for a tables base.
   * @throws {ForbiddenError} 403 `FREE_MODEL_NOT_ALLOWED` when the base is on a managed (free) model and the
   *   caller may not index on it (an API key); nothing is stored or queued.
   * @throws {FreePlanLimitError} 403 `FREE_PLAN_LIMIT` for a document that failed with no chunks
   *   when a free-plan team has no page (or document) allowance left; such a document held none.
   */
  async reprocess(teamId: string, kbId: string, docId: string, caller: IndexingCaller): Promise<KnowledgeDocumentDto> {
    const doc = await this.loadDocument(teamId, kbId, docId);
    assertMayIndex(caller, assertDocumentsBase(await this.loadBase(teamId, kbId), 'Reprocessing').embeddingModel);
    // A document that failed with no chunks holds no free-plan allowance, so reading it again takes one.
    if (!holdsAllowance(doc)) await assertWithinAllowance(teamId, doc.source === 'upload' ? 'documents' : 'websitePages', 1, kbId);
    const row = await this.repo.markPendingForReprocess(docId, KB_INGEST_STALE_MINUTES);
    if (!row) throw this.notReprocessable(await this.loadDocument(teamId, kbId, docId));
    return toDocumentDto((await enqueueOrFail(this.repo, teamId, docId)) ?? row);
  }

  // The 409 for a document reprocess refused, read after the refusal so the message matches
  // what the document is now (another click may just have moved it to `pending`).
  private notReprocessable(doc: { status: string; updatedAt: Date }): ConflictError {
    if (doc.status === 'ready') {
      return new ConflictError('DOCUMENT_NOT_FAILED', 'Only a failed document can be reprocessed; this one is ready.');
    }
    if (doc.status === 'needs_content') {
      // Re-ingesting would only index the same too-short text; the page needs its text sent.
      return new ConflictError(
        'DOCUMENT_NOT_FAILED',
        'This page needs its text, which reprocessing cannot fetch. Send it with POST /knowledge-bases/:id/documents and { "sourceUrl", "text" }, or edit the document\'s text.',
      );
    }
    if (doc.status === 'failed') {
      // Another request moved it and it failed again between the update and this read.
      return new ConflictError('DOCUMENT_NOT_FAILED', 'This document changed while it was being reprocessed. Try again.');
    }
    const retryAt = doc.updatedAt.getTime() + KB_INGEST_STALE_MINUTES * 60_000;
    const minutes = Math.max(1, Math.ceil((retryAt - Date.now()) / 60_000));
    return new ConflictError(
      'DOCUMENT_NOT_FAILED',
      `This document is still in progress (${doc.status}). If it has not finished, you can reprocess it in about ${minutes} minute${minutes === 1 ? '' : 's'}.`,
    );
  }

  /**
   * @returns The document with its full text.
   * @throws {NotFoundError} As for {@link remove}.
   */
  async get(teamId: string, kbId: string, docId: string): Promise<KnowledgeDocumentWithText> {
    const doc = await this.loadDocument(teamId, kbId, docId);
    return { ...toDocumentDto(doc), text: doc.text };
  }

  /**
   * Renames a document and/or replaces its text. Changed text gets a new content hash, goes
   * back to `pending` and is re-queued; the chunks search uses stay as they are until the
   * new ones are embedded. The same text again re-ingests nothing. NUL characters are dropped from
   * the new text first.
   *
   * @param userId - Editor, or null for an API-key caller (no audit row then).
   * @param dto - At least one of `filename`, `text`.
   * @param caller - Who asked: changed text on a base on a managed (free) model needs an allowed
   *   caller; a rename never does.
   * @returns The document, without its text.
   * @throws {NotFoundError} As for {@link remove}.
   * @throws {ConflictError} 409 `DOCUMENT_BUSY` while the document is `pending` or `processing`.
   * @throws {AppError} 400 `NO_TEXT_EXTRACTED` for empty or whitespace-only `text`; 400 `KB_KIND_MISMATCH` for `text` on a tables base.
   * @throws {ForbiddenError} 403 `FREE_MODEL_NOT_ALLOWED` when the base is on a managed (free) model and the
   *   caller may not index on it (an API key); nothing is stored or queued.
   * @throws {FreePlanLimitError} 403 `FREE_PLAN_LIMIT` for new text on a document that failed with no
   *   chunks when a free-plan team has no allowance left for it; nothing is changed.
   */
  async update(
    teamId: string,
    userId: string | null,
    kbId: string,
    docId: string,
    dto: UpdateDocumentDto,
    caller: IndexingCaller,
  ): Promise<KnowledgeDocumentDto> {
    const doc = await this.loadDocument(teamId, kbId, docId);
    const kb = dto.text !== undefined ? assertDocumentsBase(await this.loadBase(teamId, kbId), 'Replacing document text') : null;
    this.assertIdle(doc.status);
    const data: Prisma.KnowledgeDocumentUncheckedUpdateInput = {};
    let reingest = false;
    if (dto.filename !== undefined && dto.filename !== doc.filename) data.filename = dto.filename;
    if (dto.text !== undefined) {
      const text = stripNul(dto.text);
      if (text.trim() === '') {
        throw new AppError('The text is empty. Send the document text to index.', 400, 'NO_TEXT_EXTRACTED');
      }
      const contentHash = createHash('sha256').update(text).digest('hex');
      if (contentHash !== doc.contentHash) {
        assertMayIndex(caller, kb!.embeddingModel);
        // A document that failed with no chunks holds no allowance, so indexing new text takes one.
        if (!holdsAllowance(doc)) await assertWithinAllowance(teamId, doc.source === 'upload' ? 'documents' : 'websitePages', 1, kbId);
        Object.assign(data, { text, contentHash, sizeBytes: Buffer.byteLength(text), status: 'pending', error: null });
        reingest = true;
      }
    }
    let row: Omit<typeof doc, 'text'> = doc;
    if (Object.keys(data).length > 0) {
      const updated = await this.repo.updateDocumentIfIdle(docId, data);
      if (!updated) throw this.busy('pending');
      row = updated;
    }
    if (reingest) row = (await enqueueOrFail(this.repo, teamId, docId)) ?? row;
    if (userId && Object.keys(data).length > 0) {
      void audit(prisma, {
        teamId,
        actorId: userId,
        event: 'knowledge_document_updated',
        metadata: { knowledgeBaseId: kbId, documentId: docId, fields: Object.keys(dto) },
      });
    }
    return toDocumentDto(row);
  }

  /**
   * @returns The document's chunks without vectors, in document order.
   * @throws {NotFoundError} As for {@link remove}.
   */
  async listChunks(teamId: string, kbId: string, docId: string): Promise<{ data: ChunkRow[] }> {
    await this.loadDocument(teamId, kbId, docId);
    assertDocumentsBase(await this.loadBase(teamId, kbId), 'Chunks');
    return { data: await this.repo.listChunks(docId) };
  }

  /**
   * Replaces one chunk's text: embeds the new text with the base's model first, then
   * rewrites text, token count and vector in one statement, so a failed embedding changes
   * nothing. The chunk is flagged `edited`.
   *
   * @param content - New text, 1 to 20 000 characters.
   * @param caller - Who asked: a base on a managed (free) model needs an allowed caller.
   * @returns The updated chunk.
   * @throws {NotFoundError} The base, document or chunk is not this team's.
   * @throws Any {@link EmbeddingService.embed} error, mapped to its gateway status.
   * @throws {AppError} 502 `EMBEDDING_DIMENSION_MISMATCH` when the model's vector size differs from the base's stored size.
   * @throws {ConflictError} 409 `DOCUMENT_BUSY` while the document is `pending` or `processing`.
   * @throws {ForbiddenError} 403 `FREE_MODEL_NOT_ALLOWED` when the base is on a managed (free) model and the
   *   caller may not index on it (an API key); nothing is stored or queued.
   */
  async updateChunk(
    teamId: string,
    userId: string | null,
    kbId: string,
    docId: string,
    chunkId: string,
    content: string,
    caller: IndexingCaller,
  ): Promise<ChunkRow> {
    const doc = await this.loadDocument(teamId, kbId, docId);
    const kb = assertDocumentsBase(await this.loadBase(teamId, kbId), 'Chunks');
    assertMayIndex(caller, kb.embeddingModel);
    this.assertIdle(doc.status);
    const chunk = await this.loadChunk(teamId, docId, chunkId);
    const { vectors } = await this.embeddings.embed({ teamId, ...caller }, kb.embeddingModelId, [content]);
    const vector = vectors[0]!;
    if (vector.length !== kb.dimensions) {
      throw new AppError(
        `The embedding model returned a vector of size ${vector.length}, but this knowledge base stores size ${kb.dimensions}.`,
        502,
        'EMBEDDING_DIMENSION_MISMATCH',
      );
    }
    const tokenCount = countTokens(content);
    if (!(await this.repo.updateChunk(chunkId, content, tokenCount, vector))) throw await this.chunkWriteMissed(teamId, docId);
    if (userId) {
      void audit(prisma, {
        teamId,
        actorId: userId,
        event: 'knowledge_chunk_updated',
        metadata: { knowledgeBaseId: kbId, documentId: docId, chunkId },
      });
    }
    return { ...chunk, content, tokenCount, edited: true };
  }

  /**
   * Deletes one chunk, so search stops returning it, and lowers the document's `chunkCount`.
   *
   * @throws {NotFoundError} The base, document or chunk is not this team's.
   * @throws {ConflictError} 409 `DOCUMENT_BUSY` while the document is `pending` or `processing`.
   */
  async removeChunk(teamId: string, userId: string | null, kbId: string, docId: string, chunkId: string): Promise<void> {
    const doc = await this.loadDocument(teamId, kbId, docId);
    assertDocumentsBase(await this.loadBase(teamId, kbId), 'Chunks');
    this.assertIdle(doc.status);
    await this.loadChunk(teamId, docId, chunkId);
    if (!(await this.repo.deleteChunk(chunkId, docId))) throw await this.chunkWriteMissed(teamId, docId);
    if (userId) {
      void audit(prisma, {
        teamId,
        actorId: userId,
        event: 'knowledge_chunk_deleted',
        metadata: { knowledgeBaseId: kbId, documentId: docId, chunkId },
      });
    }
  }

  private assertIdle(status: string): void {
    if (status === 'pending' || status === 'processing') throw this.busy(status);
  }

  private busy(status: string): ConflictError {
    return new ConflictError('DOCUMENT_BUSY', `This document is ${status}; wait until it is indexed before editing it.`);
  }

  /** After a conditional chunk write matched nothing: busy if the document started indexing, else the chunk is gone. */
  private async chunkWriteMissed(teamId: string, docId: string): Promise<Error> {
    const doc = await this.repo.findDocument(teamId, docId);
    return doc && (doc.status === 'pending' || doc.status === 'processing') ? this.busy(doc.status) : new NotFoundError('Chunk not found.');
  }

  private async loadChunk(teamId: string, docId: string, chunkId: string): Promise<ChunkRow> {
    const chunk = await this.repo.findChunk(teamId, docId, chunkId);
    if (!chunk) throw new NotFoundError('Chunk not found.');
    return chunk;
  }

  private async loadBase(teamId: string, kbId: string) {
    const kb = await this.repo.findById(teamId, kbId);
    if (!kb) throw new NotFoundError('Knowledge base not found.');
    return kb;
  }

  private async assertBase(teamId: string, kbId: string): Promise<void> {
    await this.loadBase(teamId, kbId);
  }

  private async loadDocument(teamId: string, kbId: string, docId: string) {
    await this.assertBase(teamId, kbId);
    const doc = await this.repo.findDocument(teamId, docId);
    if (!doc || doc.knowledgeBaseId !== kbId) throw new NotFoundError('Document not found.');
    return doc;
  }
}
