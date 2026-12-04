import { Prisma } from '@prisma/client';
import prisma from '../shared/db/client';
import { holdsAllowance } from '../free-plan/holds-allowance';
import type { GatewayModelKind, KnowledgeBase, KnowledgeDocument, knowledge_document_status } from '@prisma/client';
import type { ChunkInsert, ChunkRow, KnowledgeBaseWithStats, KbSearchHit } from './knowledge.types';

/** What {@link KnowledgeRepository.withTablesBaseLock} lets its callback do, all inside the locked transaction. */
export type TablesLockScope = {
  /** The base's documents, newest first, without their text. */
  listDocuments(): Promise<Array<Omit<KnowledgeDocument, 'text'>>>;
  /** One document of the team, with its text, or null. */
  findDocument(teamId: string, id: string): Promise<KnowledgeDocument | null>;
  /** Creates the rows in order; any failure rolls the whole transaction back. */
  createDocuments(rows: Prisma.KnowledgeDocumentUncheckedCreateInput[]): Promise<KnowledgeDocument[]>;
  /** Updates a table only while its `contentHash` is still `expectedHash`; null when it is not. */
  updateTableIfHash(id: string, expectedHash: string, data: Prisma.KnowledgeDocumentUncheckedUpdateInput): Promise<Omit<KnowledgeDocument, 'text'> | null>;
};

/** A table of a tables base without its CSV text (see {@link KnowledgeRepository.listTableMeta}). */
export type TableMeta = Pick<KnowledgeDocument, 'id' | 'knowledgeBaseId' | 'tableName' | 'rowCount' | 'columns' | 'sampleRows'>;

const withModel = { embeddingModel: { select: { publicName: true, managed: true } } } as const;

type RowWithModel = Prisma.KnowledgeBaseGetPayload<{ include: typeof withModel }>;

/**
 * Checks an active base's model. A documents base always has one (deleting a model a base
 * uses is refused; only a soft-deleted base can lose it); a tables base never has one.
 *
 * @throws {Error} A documents base without its model or vector size, rather than embedding with none.
 */
function live<T extends RowWithModel>(row: T): T {
  if (row.kind === 'documents' && (!row.embeddingModelId || !row.embeddingModel || row.dimensions === null)) {
    throw new Error(`Knowledge base ${row.id} has no embedding model.`);
  }
  return row;
}

/**
 * Transaction limits for a document's chunk swap. Prisma's default 5 s timeout is far too
 * short: a 10 MB document is thousands of chunks of 1,536-dimension vectors, sent 200 rows per
 * INSERT, and a swap that outlives the timeout fails on every retry while re-embedding (and
 * paying for) the whole document each time.
 */
const CHUNK_SWAP_TX = { maxWait: 15_000, timeout: 180_000 } as const;

/**
 * The only file that queries the knowledge-base tables, including the raw pgvector SQL
 * (Prisma cannot read or write a `vector` column).
 */
export class KnowledgeRepository {
  /**
   * @param teamId - Isolation boundary.
   * @param name - Exact name.
   * @returns The active base with this name, or null.
   */
  async findActiveByName(teamId: string, name: string): Promise<{ id: string } | null> {
    return prisma.knowledgeBase.findFirst({ where: { teamId, name, deletedAt: null }, select: { id: true } });
  }

  /**
   * @param data - The new row's fields.
   * @returns The created base with its (zero) stats, or null when another active base of the team
   *   already has this name (the partial unique index decides, so a concurrent create cannot slip past).
   */
  async create(data: Prisma.KnowledgeBaseUncheckedCreateInput): Promise<KnowledgeBaseWithStats | null> {
    try {
      const row = await prisma.knowledgeBase.create({ data, include: withModel });
      return { ...live(row), documentCount: 0, chunkCount: 0 };
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') return null;
      throw err;
    }
  }

  /**
   * @param teamId - Isolation boundary.
   * @returns Active bases, newest first, with document and chunk totals.
   */
  async list(teamId: string): Promise<KnowledgeBaseWithStats[]> {
    const rows = await prisma.knowledgeBase.findMany({
      where: { teamId, deletedAt: null },
      include: withModel,
      orderBy: { createdAt: 'desc' },
    });
    const stats = await this.stats(rows.map((r) => r.id));
    return rows.map((r) => ({ ...live(r), ...(stats.get(r.id) ?? { documentCount: 0, chunkCount: 0 }) }));
  }

  /**
   * @param teamId - Isolation boundary.
   * @param id - Base id.
   * @returns The active base with its stats, or null when absent, deleted or another team's.
   */
  async findById(teamId: string, id: string): Promise<KnowledgeBaseWithStats | null> {
    const row = await prisma.knowledgeBase.findFirst({ where: { id, teamId, deletedAt: null }, include: withModel });
    if (!row) return null;
    const stats = await this.stats([id]);
    return { ...live(row), ...(stats.get(id) ?? { documentCount: 0, chunkCount: 0 }) };
  }

  /**
   * @param teamId - Isolation boundary.
   * @param ids - Base ids.
   * @returns The active bases among `ids` that belong to the team.
   */
  async findManyByIds(teamId: string, ids: string[]): Promise<Array<{ id: string; name: string; description: string; kind: KnowledgeBase['kind'] }>> {
    return prisma.knowledgeBase.findMany({
      where: { teamId, id: { in: ids }, deletedAt: null },
      select: { id: true, name: true, description: true, kind: true },
    });
  }

  /**
   * @param teamId - Isolation boundary.
   * @param modelId - A gateway model id taken from a request body.
   * @returns The model's public name, kind and whether it is a free-plan managed model, or null
   *   when it is not one of this team's.
   */
  async findGatewayModel(teamId: string, modelId: string): Promise<{ publicName: string; kind: GatewayModelKind; managed: boolean } | null> {
    return prisma.gatewayModel.findFirst({ where: { id: modelId, teamId }, select: { publicName: true, kind: true, managed: true } });
  }

  /**
   * @param id - Base id (already checked to be the caller's).
   * @param data - Fields to change.
   * @returns False when a new `name` is already another active base's of the team; nothing is
   *   changed then.
   */
  async update(id: string, data: Prisma.KnowledgeBaseUncheckedUpdateInput): Promise<boolean> {
    try {
      await prisma.knowledgeBase.update({ where: { id }, data });
      return true;
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') return false;
      throw err;
    }
  }

  /**
   * Soft-deletes the base and hard-deletes its documents (their chunks cascade), so the
   * stored text and vectors do not outlive the base the user deleted. Its website sitemap is
   * deleted too: the row's foreign key cascades only on a hard delete, and a sitemap left
   * behind would keep being queued by the crawl schedule. The sitemap goes first, so a crawl
   * still running sees it gone and stores no more pages.
   *
   * @param id - Base id (already checked to be the caller's).
   */
  async softDelete(id: string): Promise<void> {
    await prisma.$transaction([
      prisma.knowledgeSitemap.deleteMany({ where: { knowledgeBaseId: id } }),
      prisma.knowledgeDocument.deleteMany({ where: { knowledgeBaseId: id } }),
      prisma.agentKnowledgeBase.deleteMany({ where: { knowledgeBaseId: id } }),
      prisma.knowledgeBase.update({ where: { id }, data: { deletedAt: new Date() } }),
    ]);
  }

  /**
   * Sets every `ready` or `failed` document of a base to `pending` so it is ingested again.
   * Documents already `pending` or `processing` are left alone: a `pending` one reads the
   * base's settings when it starts, and a `processing` one re-reads them before it stores its chunks.
   *
   * A `failed` document with no chunks holds no free-plan allowance, so it is moved only while
   * `allowance` has room for its kind (oldest first); the rest stay `failed`.
   *
   * @param knowledgeBaseId - Base id (already checked to be the caller's).
   * @param allowance - Pages and documents the team may still add; null for no limit (the default).
   * @returns The ids that were changed, in no particular order.
   */
  async markSettledDocumentsPending(
    knowledgeBaseId: string,
    allowance: { websitePages: number | null; documents: number | null } = { websitePages: null, documents: null },
  ): Promise<string[]> {
    return prisma.$transaction(async (tx) => {
      const where = { knowledgeBaseId, status: { in: ['ready', 'failed'] as knowledge_document_status[] } };
      const rows = await tx.knowledgeDocument.findMany({
        where,
        select: { id: true, status: true, chunkCount: true, source: true },
        orderBy: { createdAt: 'asc' },
      });
      const left = { ...allowance };
      const ids = rows
        .filter((r) => {
          if (holdsAllowance(r)) return true;
          const kind = r.source === 'upload' ? 'documents' : 'websitePages';
          const room = left[kind];
          if (room === null) return true;
          if (room <= 0) return false;
          left[kind] = room - 1;
          return true;
        })
        .map((r) => r.id);
      await tx.knowledgeDocument.updateMany({ where: { id: { in: ids }, ...where }, data: { status: 'pending', error: null } });
      return ids;
    });
  }

  /**
   * @param rows - New documents, all `pending`.
   * @returns The created rows, in input order.
   */
  async createDocuments(rows: Prisma.KnowledgeDocumentUncheckedCreateInput[]): Promise<KnowledgeDocument[]> {
    return prisma.$transaction(rows.map((data) => prisma.knowledgeDocument.create({ data })));
  }

  /**
   * Runs `work` in one transaction that first takes a Postgres advisory lock keyed on the
   * base, so uploads and row edits on one tables base run one at a time: the 20-file and
   * 50 MB limits are checked against what the previous writer left, and two writers cannot
   * pick the same table name. The lock is released when the transaction ends. Other bases
   * are not blocked.
   *
   * @param knowledgeBaseId - Base id (already checked to be the caller's).
   * @param work - Reads and writes through the given scope only; it may take seconds (a
   *   sandboxed CSV rewrite), so the transaction allows 60 s.
   * @returns Whatever `work` returns; its throw rolls the transaction back.
   */
  async withTablesBaseLock<T>(knowledgeBaseId: string, work: (scope: TablesLockScope) => Promise<T>): Promise<T> {
    return prisma.$transaction(
      async (tx) => {
        await tx.$executeRaw(Prisma.sql`SELECT pg_advisory_xact_lock(hashtextextended(${knowledgeBaseId}, 0))`);
        return work({
          listDocuments: () => tx.knowledgeDocument.findMany({ where: { knowledgeBaseId }, omit: { text: true }, orderBy: { createdAt: 'desc' } }),
          findDocument: (teamId, id) => tx.knowledgeDocument.findFirst({ where: { id, teamId } }),
          createDocuments: async (rows) => {
            const created: KnowledgeDocument[] = [];
            for (const data of rows) created.push(await tx.knowledgeDocument.create({ data }));
            return created;
          },
          updateTableIfHash: async (id, expectedHash, data) => {
            const { count } = await tx.knowledgeDocument.updateMany({ where: { id, contentHash: expectedHash }, data });
            if (count === 0) return null;
            return tx.knowledgeDocument.findUniqueOrThrow({ where: { id }, omit: { text: true } });
          },
        });
      },
      { maxWait: 15_000, timeout: 60_000 },
    );
  }

  /**
   * @param knowledgeBaseId - Base id (already checked to be the caller's).
   * @returns A tables base's documents, oldest first, WITH their CSV text (one table each).
   */
  async listTableDocuments(knowledgeBaseId: string): Promise<KnowledgeDocument[]> {
    return prisma.knowledgeDocument.findMany({
      where: { knowledgeBaseId, tableName: { not: null } },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
  }

  /**
   * A tables base's tables without their CSV text: what an agent's `query_<name>` tool
   * description needs, read at the start of every agent run with no SQL slot held, so it must
   * not pull up to 50 MB of text into the API process.
   *
   * @param knowledgeBaseId - Base id (already checked to be the caller's).
   * @returns Each table's id, base id, name, row count, columns and stored sample rows, oldest
   *   first (the order {@link listTableDocuments} uses).
   */
  async listTableMeta(knowledgeBaseId: string): Promise<TableMeta[]> {
    return prisma.knowledgeDocument.findMany({
      where: { knowledgeBaseId, tableName: { not: null } },
      select: { id: true, knowledgeBaseId: true, tableName: true, rowCount: true, columns: true, sampleRows: true },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
  }

  /**
   * @param knowledgeBaseId - Base id (already checked to be the caller's).
   * @returns Its documents, newest first, without their text.
   */
  async listDocuments(knowledgeBaseId: string): Promise<Array<Omit<KnowledgeDocument, 'text'>>> {
    return prisma.knowledgeDocument.findMany({
      where: { knowledgeBaseId },
      omit: { text: true },
      orderBy: { createdAt: 'desc' },
    });
  }

  /**
   * @param knowledgeBaseId - A base the caller already checked is theirs.
   * @param sourceUrl - A web page's URL.
   * @returns The base's document for that page, without its text, or null.
   */
  async findDocumentBySourceUrl(knowledgeBaseId: string, sourceUrl: string): Promise<Omit<KnowledgeDocument, 'text'> | null> {
    return prisma.knowledgeDocument.findUnique({
      where: { knowledgeBaseId_sourceUrl: { knowledgeBaseId, sourceUrl } },
      omit: { text: true },
    });
  }

  /**
   * Creates a document for a pushed web page.
   *
   * @returns The document without its text, or null when the base already has one for that URL
   *   (a request or crawl that created it first).
   */
  async createPushedDocument(data: Prisma.KnowledgeDocumentUncheckedCreateInput): Promise<Omit<KnowledgeDocument, 'text'> | null> {
    try {
      return await prisma.knowledgeDocument.create({ data, omit: { text: true } });
    } catch (err) {
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') return null;
      throw err;
    }
  }

  /**
   * @param teamId - Isolation boundary.
   * @param id - Document id.
   * @returns The document (with its text), or null when absent or another team's.
   */
  async findDocument(teamId: string, id: string): Promise<KnowledgeDocument | null> {
    return prisma.knowledgeDocument.findFirst({ where: { id, teamId } });
  }

  /**
   * A document without its text: for a caller that must check it before it may hold the text
   * (a tables request waiting for a SQL slot).
   *
   * @param teamId - Isolation boundary.
   * @param id - Document id.
   * @returns The document without `text`, or null when absent or another team's.
   */
  async findDocumentMeta(teamId: string, id: string): Promise<Omit<KnowledgeDocument, 'text'> | null> {
    return prisma.knowledgeDocument.findFirst({ where: { id, teamId }, omit: { text: true } });
  }

  /**
   * A table's CSV text, read in one query with the hash and the column types it has, so a caller
   * can tell which version it got and reads that version's CSV with that version's types (a
   * row edit can widen a column, BIGINT to DOUBLE, between an earlier read and this one).
   *
   * @param teamId - Isolation boundary.
   * @param id - Document id.
   * @param expectedHash - When given, the text is returned only while the table still has this
   *   `contentHash`.
   * @returns The text, its `contentHash` and its stored `columns`, or null when the document is
   *   absent, another team's, or (with `expectedHash`) changed since.
   */
  async findTableText(
    teamId: string,
    id: string,
    expectedHash?: string,
  ): Promise<Pick<KnowledgeDocument, 'text' | 'contentHash' | 'columns'> | null> {
    return prisma.knowledgeDocument.findFirst({
      where: { id, teamId, ...(expectedHash === undefined ? {} : { contentHash: expectedHash }) },
      select: { text: true, contentHash: true, columns: true },
    });
  }

  /**
   * @param id - Document id.
   * @param status - New status.
   * @param fields - `error` (null clears it) and `chunkCount`.
   * @returns The updated document without its text.
   */
  async setDocumentStatus(
    id: string,
    status: knowledge_document_status,
    fields: { error?: string | null; chunkCount?: number } = {},
  ): Promise<Omit<KnowledgeDocument, 'text'>> {
    return prisma.knowledgeDocument.update({ where: { id }, data: { status, ...fields }, omit: { text: true } });
  }

  /**
   * Marks several documents `failed` with one message in one statement.
   *
   * @param ids - Document ids (already checked to be the caller's); may be empty.
   * @param error - The message stored on each.
   * @returns The updated documents without their text, in no particular order.
   */
  async failDocuments(ids: string[], error: string): Promise<Array<Omit<KnowledgeDocument, 'text'>>> {
    if (ids.length === 0) return [];
    await prisma.knowledgeDocument.updateMany({ where: { id: { in: ids } }, data: { status: 'failed', error } });
    return prisma.knowledgeDocument.findMany({ where: { id: { in: ids } }, omit: { text: true } });
  }

  /**
   * Moves a document back to `pending` for a reprocess, in one conditional update so two
   * clicks cannot both pass: only a `failed` document, or a `pending`/`processing` one not
   * updated for `staleMinutes` (a lost job or an API that died before queueing), qualifies.
   *
   * @param id - Document id (already checked to be the caller's).
   * @param staleMinutes - How long an in-progress document must have sat still; positive.
   * @returns The document, now `pending`, without its text; null when it did not qualify (a
   *   `ready` one, a younger in-progress one, one another request just moved, or a deleted one).
   */
  async markPendingForReprocess(id: string, staleMinutes: number): Promise<Omit<KnowledgeDocument, 'text'> | null> {
    const staleBefore = new Date(Date.now() - staleMinutes * 60_000);
    const { count } = await prisma.knowledgeDocument.updateMany({
      where: {
        id,
        OR: [{ status: 'failed' }, { status: { in: ['pending', 'processing'] }, updatedAt: { lt: staleBefore } }],
      },
      data: { status: 'pending', error: null },
    });
    if (count === 0) return null;
    return prisma.knowledgeDocument.findUniqueOrThrow({ where: { id }, omit: { text: true } });
  }

  /**
   * @param id - Document id (already checked to be the caller's).
   * @param data - Fields to change.
   * @returns The updated document without its text.
   */
  async updateDocument(id: string, data: Prisma.KnowledgeDocumentUncheckedUpdateInput): Promise<Omit<KnowledgeDocument, 'text'>> {
    return prisma.knowledgeDocument.update({ where: { id }, data, omit: { text: true } });
  }

  /**
   * Like {@link updateDocument}, but only while the document is `ready` or `failed`, decided
   * in the UPDATE itself so an ingest starting between a read and this write cannot be raced.
   *
   * @param id - Document id (already checked to be the caller's).
   * @param data - Fields to change.
   * @returns The updated document without its text, or null when it was `pending`/`processing` (or deleted).
   *   A `needs_content` page counts as idle: its text is what the team sends to fix it.
   */
  async updateDocumentIfIdle(id: string, data: Prisma.KnowledgeDocumentUncheckedUpdateInput): Promise<Omit<KnowledgeDocument, 'text'> | null> {
    const { count } = await prisma.knowledgeDocument.updateMany({ where: { id, status: { notIn: ['pending', 'processing'] } }, data });
    if (count === 0) return null;
    return prisma.knowledgeDocument.findUniqueOrThrow({ where: { id }, omit: { text: true } });
  }

  /**
   * @param teamId - Isolation boundary.
   * @param documentId - The chunk's document.
   * @param chunkId - Chunk id.
   * @returns The chunk without its vector, or null when absent, in another document or another team's.
   */
  async findChunk(teamId: string, documentId: string, chunkId: string): Promise<ChunkRow | null> {
    return prisma.knowledgeChunk.findFirst({
      where: { id: chunkId, documentId, teamId },
      select: { id: true, position: true, content: true, tokenCount: true, edited: true },
    });
  }

  /**
   * @param documentId - Document id (already checked to be the caller's).
   * @returns Its chunks without vectors, in document order.
   */
  async listChunks(documentId: string): Promise<ChunkRow[]> {
    return prisma.knowledgeChunk.findMany({
      where: { documentId },
      select: { id: true, position: true, content: true, tokenCount: true, edited: true },
      orderBy: { position: 'asc' },
    });
  }

  /**
   * Rewrites one chunk's text, token count and vector in a single statement and marks it
   * `edited`, so search never sees new text with the old vector.
   *
   * @param chunkId - Chunk id (already checked to be the caller's).
   * @param content - New text.
   * @param tokenCount - Token count of `content`.
   * @param embedding - Vector of `content`, of the base's dimension.
   * @returns False when the chunk no longer exists or its document is `pending`/`processing`
   *   (a re-ingest would replace the edit).
   */
  async updateChunk(chunkId: string, content: string, tokenCount: number, embedding: number[]): Promise<boolean> {
    const n = await prisma.$executeRaw`
      UPDATE knowledge_chunks
      SET content = ${content}, token_count = ${tokenCount}, embedding = ${`[${embedding.join(',')}]`}::vector, edited = true
      WHERE id = ${chunkId}::uuid
        AND document_id IN (SELECT id FROM knowledge_documents WHERE status IN ('ready', 'failed'))`;
    return n > 0;
  }

  /**
   * Deletes one chunk and decrements its document's `chunkCount` in one transaction. Locks the
   * document row first, the same order as {@link replaceChunks}: locking the chunk first and the
   * document second deadlocked (40P01) against a swap that holds the document and waits on chunks.
   *
   * @param chunkId - Chunk id (already checked to be the caller's).
   * @param documentId - The chunk's document.
   * @returns False when the chunk no longer exists or its document is `pending`/`processing`.
   */
  async deleteChunk(chunkId: string, documentId: string): Promise<boolean> {
    return prisma.$transaction(async (tx) => {
      await tx.$queryRaw(Prisma.sql`SELECT id FROM knowledge_documents WHERE id = ${documentId}::uuid FOR UPDATE`);
      const n = await tx.$executeRaw`
        DELETE FROM knowledge_chunks
        WHERE id = ${chunkId}::uuid AND document_id = ${documentId}::uuid
          AND document_id IN (SELECT id FROM knowledge_documents WHERE status IN ('ready', 'failed'))`;
      if (n === 0) return false;
      await tx.knowledgeDocument.update({ where: { id: documentId }, data: { chunkCount: { decrement: 1 } } });
      return true;
    });
  }

  /**
   * Hard-deletes a document; its chunks cascade.
   *
   * @param id - Document id.
   */
  async deleteDocument(id: string): Promise<void> {
    await prisma.knowledgeDocument.delete({ where: { id } });
  }

  /**
   * Swaps a document's chunks in one transaction: drops the old ones, inserts `rows`, and
   * marks the document `ready`. Search sees either the previous set or the new one, never
   * a mix or an empty document. The transaction first locks the document row, so two swaps of
   * one document run one after the other and the second deletes the first's chunks: without
   * the lock, under READ COMMITTED the second DELETE does not see the first's inserts and the
   * document keeps both sets.
   *
   * @param documentId - The document being (re-)indexed.
   * @param rows - The new chunks; each `embedding` must have the base's dimension. May be empty.
   * @param fields - `chunkCount` of the new set and `indexedHash`, the content hash they were built from.
   * @throws The transaction's own error past {@link CHUNK_SWAP_TX}'s timeout; the old chunks are kept.
   */
  async replaceChunks(documentId: string, rows: ChunkInsert[], fields: { chunkCount: number; indexedHash: string }): Promise<void> {
    await prisma.$transaction(async (tx) => {
      await tx.$queryRaw(Prisma.sql`SELECT id FROM knowledge_documents WHERE id = ${documentId}::uuid FOR UPDATE`);
      await tx.$executeRaw`DELETE FROM knowledge_chunks WHERE document_id = ${documentId}::uuid`;
      for (let i = 0; i < rows.length; i += 200) {
        const values = rows.slice(i, i + 200).map(
          (r) => Prisma.sql`(${r.teamId}::uuid, ${r.knowledgeBaseId}::uuid, ${r.documentId}::uuid, ${r.position}, ${r.content}, ${r.tokenCount}, ${`[${r.embedding.join(',')}]`}::vector)`,
        );
        await tx.$executeRaw`
          INSERT INTO knowledge_chunks (team_id, knowledge_base_id, document_id, position, content, token_count, embedding)
          VALUES ${Prisma.join(values)}`;
      }
      await tx.knowledgeDocument.update({
        where: { id: documentId },
        data: { status: 'ready', error: null, chunkCount: fields.chunkCount, indexedHash: fields.indexedHash },
      });
    }, CHUNK_SWAP_TX);
  }

  /**
   * Exact nearest-neighbour search by cosine distance within one base, over every stored chunk,
   * whatever its document's status: a re-ingest swaps chunks atomically, so a document being
   * re-embedded or failed still serves its previous version.
   *
   * @param knowledgeBaseId - The base to search.
   * @param vector - Query vector, of the base's dimension.
   * @param topK - Most hits to return.
   * @returns Hits, best first, with `score = 1 - cosine distance`.
   */
  async searchChunks(knowledgeBaseId: string, vector: number[], topK: number): Promise<KbSearchHit[]> {
    const v = `[${vector.join(',')}]`;
    const rows = await prisma.$queryRaw<
      Array<{ chunkId: string; documentId: string; filename: string; sourceUrl: string | null; content: string; score: number }>
    >`
      SELECT c.id AS "chunkId", c.document_id AS "documentId", d.filename, d.source_url AS "sourceUrl", c.content,
             (1 - (c.embedding <=> ${v}::vector))::float8 AS score
      FROM knowledge_chunks c
      JOIN knowledge_documents d ON d.id = c.document_id
      WHERE c.knowledge_base_id = ${knowledgeBaseId}::uuid
      ORDER BY c.embedding <=> ${v}::vector
      LIMIT ${topK}`;
    return rows.map((r) => ({ ...r, score: Number(r.score) }));
  }

  /** Document and chunk totals per base. */
  private async stats(ids: string[]): Promise<Map<string, { documentCount: number; chunkCount: number }>> {
    if (ids.length === 0) return new Map();
    const groups = await prisma.knowledgeDocument.groupBy({
      by: ['knowledgeBaseId'],
      where: { knowledgeBaseId: { in: ids } },
      _count: { _all: true },
      _sum: { chunkCount: true },
    });
    return new Map(
      groups.map((g) => [g.knowledgeBaseId, { documentCount: g._count._all, chunkCount: g._sum.chunkCount ?? 0 }]),
    );
  }
}
