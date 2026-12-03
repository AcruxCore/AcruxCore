import type { NamespaceHost } from './host';

/**
 * Most file bytes sent in one upload request. The shipped web nginx refuses a body over
 * 11 MB with an HTML 413 (`client_max_body_size 11m`); 10 MB of files plus the multipart
 * envelope stays under it. A single file of up to the API's 10 MB limit is sent alone.
 */
const MAX_UPLOAD_REQUEST_BYTES = 10 * 1024 * 1024;

/** Most files the API takes in one upload request (`MAX_FILES_PER_UPLOAD`). */
const MAX_FILES_PER_UPLOAD_REQUEST = 20;

/** What a base holds: text documents searched by meaning, or CSV/XLSX tables queried with SQL. */
export type KnowledgeBaseKind = 'documents' | 'tables';

/** How a documents base splits text into chunks. */
export type ChunkStrategy = 'recursive' | 'fixed' | 'markdown' | 'semantic';

/** A hosted knowledge base, as the API returns it. */
export interface KnowledgeBase {
  id: string;
  name: string;
  /** Shown to the model as the description of this base's search tool. */
  description: string;
  /** `documents` bases are searched by meaning; `tables` bases are queried with SQL. */
  kind: KnowledgeBaseKind;
  /** Null for a tables base, which has no embedding model. */
  embeddingModelId: string | null;
  /** The embedding model's public name; null for a tables base. */
  embeddingModel: string | null;
  /** Vector size, fixed by the embedding model when the base was created; null for a tables base. */
  dimensions: number | null;
  chunkStrategy: ChunkStrategy;
  chunkSize: number;
  chunkOverlap: number;
  documentCount: number;
  chunkCount: number;
  createdAt: string;
  updatedAt: string;
}

/** `knowledgeBases.create` input for a documents base (the default `kind`). */
export interface CreateDocumentsBaseInput {
  kind?: 'documents';
  /** Unique per team; also names the agent's search tool (`search_<name>`). */
  name: string;
  /** Tells the model when to search this base. */
  description?: string;
  /** A gateway model id that can embed; the server probes it before saving. */
  embeddingModelId: string;
  /** Tokens per chunk, 100–2000. Default 500. */
  chunkSize?: number;
  /** Tokens shared by neighbouring chunks, 0–500 and below `chunkSize`. Default 50. */
  chunkOverlap?: number;
  /** How text is split. Default `recursive`. */
  chunkStrategy?: ChunkStrategy;
}

/** `knowledgeBases.create` input for a tables base: CSV/XLSX files the agent queries with SQL (`query_<name>`). */
export interface CreateTablesBaseInput {
  kind: 'tables';
  name: string;
  description?: string;
}

/** What `knowledgeBases.create` takes; `kind` picks the shape. */
export type CreateKnowledgeBaseInput = CreateDocumentsBaseInput | CreateTablesBaseInput;

/** What `knowledgeBases.update` takes; every field optional. A tables base takes only `name` and `description`. */
export type UpdateKnowledgeBaseInput = Partial<Omit<CreateDocumentsBaseInput, 'kind'>>;

/** What `knowledgeBases.update` returns: the base, plus how many documents were queued for re-embedding. */
export type UpdatedKnowledgeBase = KnowledgeBase & { reingesting: number };

/** One stored document. Its text is never returned. */
export interface KnowledgeDocument {
  id: string;
  knowledgeBaseId: string;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  /**
   * `pending` → `processing` → `ready`, or `failed` with `error` set. `needs_content`: a
   * website page the crawler could not read (usually built with JavaScript); push its text
   * with `sourceUrl` to fill it. A poller waiting for a settled document stops on
   * `ready`, `failed` or `needs_content`.
   */
  status: 'pending' | 'processing' | 'ready' | 'failed' | 'needs_content';
  error: string | null;
  chunkCount: number;
  /** SHA-256 of the stored text. For a table, send it back as `expectedHash` when editing rows. */
  contentHash: string;
  /** True when the text changed after the chunks search uses were built. */
  searchUsesPreviousVersion: boolean;
  /** Tables bases: the SQL table this file is; null for a documents base. */
  tableName: string | null;
  /** Tables bases: column names and DuckDB types; null for a documents base. */
  columns: Array<{ name: string; type: string }> | null;
  /** Tables bases: data rows, header excluded; null for a documents base. */
  rowCount: number | null;
  /** `upload` (a file or pasted text), `sitemap` (read by the crawler) or `push` (text sent for a URL). */
  source: 'upload' | 'sitemap' | 'push';
  /** The web page this document is; null for an upload. */
  sourceUrl: string | null;
  /** When the crawler last fetched the page or found it unchanged; null otherwise. */
  fetchedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

/** A document with its full text, as `getDocument` returns it. */
export type KnowledgeDocumentWithText = KnowledgeDocument & { text: string };

/** One stored chunk, as `listChunks` returns it (no vector). */
export interface KnowledgeChunk {
  id: string;
  position: number;
  content: string;
  tokenCount: number;
  /** True once a person changed the text. */
  edited: boolean;
}

/** A SQL result: the columns, one array of values per row, and paging flags. */
export interface SqlResult {
  columns: Array<{ name: string; type: string }>;
  rows: unknown[][];
  /** Rows the query produced in total, before the row cap. */
  rowCount: number;
  /** True when rows past the returned page exist. */
  truncated: boolean;
}

/** A page of a table's rows; `contentHash` is the `expectedHash` for the next edit. */
export type TableRowsPage = SqlResult & { contentHash: string };

/** One file for `knowledgeBases.uploadFiles`. */
export interface UploadFile {
  /** Its extension decides how it is read: `.pdf`, `.md`, `.txt` or `.docx` for a documents base; `.csv` or `.xlsx` for a tables base. */
  filename: string;
  /** The file's bytes, or its text. */
  data: Uint8Array | ArrayBuffer | Blob | string;
  /** Sent as the part's type; the server goes by the filename's extension. */
  contentType?: string;
}

/** One search result: a chunk and how close it is to the query. */
export interface KnowledgeSearchHit {
  chunkId: string;
  documentId: string;
  filename: string;
  /** The web page the passage comes from (a crawled or pushed page); null for an upload. */
  sourceUrl: string | null;
  content: string;
  /** `1 - cosine distance`; higher is closer. */
  score: number;
  /** The reranker's relevance score, when the rerank stage ran. */
  rerankScore?: number;
  /** The decision model's probability that the chunk is relevant, when the decide stage ran. */
  decision?: number;
}

/** What one stage of a search did; a failed stage was skipped. */
export interface StageOutcome {
  ok: boolean;
  /** Why the stage failed. */
  error?: string;
}

/** Options for `search` and `searchDetailed`. */
export interface KnowledgeSearchOptions {
  /** How many chunks, 1–20 (default 5). */
  topK?: number;
  /** A gateway model id of kind `rerank` (on the team's Jina connection), or null for none. */
  rerankModelId?: string | null;
  /** A gateway model id served by the Decisions API; chunks it rates under the threshold are dropped. */
  deciderModelId?: string | null;
  /** 0–1, default 0.5. */
  deciderThreshold?: number;
}

/** A search's full outcome, as `searchDetailed` returns it. */
export interface KnowledgeSearchResult {
  hits: KnowledgeSearchHit[];
  /** Chunks the decider rated below the threshold, with their `decision`. */
  dropped: KnowledgeSearchHit[];
  stages: { rerank?: StageOutcome; decide?: StageOutcome };
}

/**
 * Hosted knowledge bases, reached as `hub.knowledgeBases`. Documents are chunked and
 * embedded on AcruxCore. Attach a base to an agent (`agents.create({ knowledgeBases })`)
 * and the agent offers it to the model as a `search_<name>` tool; no tool binding needed.
 */
export class KnowledgeBasesNamespace {
  constructor(private readonly client: NamespaceHost) {}

  /**
   * Creates a knowledge base.
   *
   * @param input - Name, `kind` (default `documents`), and for a documents base the embedding model and chunking.
   * @returns The new base; a documents base has `dimensions` read from its embedding model.
   * @throws {acruxcoreError} API_ERROR 400 `EMBEDDING_PROBE_FAILED` when the model cannot
   *   embed; 409 `KB_NAME_TAKEN` for a duplicate name; 404 for an unknown model.
   */
  async create(input: CreateKnowledgeBaseInput): Promise<KnowledgeBase> {
    return this.json('POST', '/knowledge-bases', input, 'creating knowledge base');
  }

  /**
   * Lists the team's knowledge bases.
   *
   * @returns Every base, with its document and chunk totals.
   * @throws {acruxcoreError} API_ERROR on a non-2xx response.
   */
  async list(): Promise<KnowledgeBase[]> {
    return (await this.json<{ data: KnowledgeBase[] }>('GET', '/knowledge-bases', undefined, 'listing knowledge bases')).data;
  }

  /**
   * Fetches one knowledge base.
   *
   * @param id - The base's id.
   * @returns The base.
   * @throws {acruxcoreError} API_ERROR 404 for an unknown or deleted base.
   */
  async get(id: string): Promise<KnowledgeBase> {
    return this.json('GET', `/knowledge-bases/${encodeURIComponent(id)}`, undefined, 'fetching knowledge base');
  }

  /**
   * Updates a knowledge base. The embedding model can change only while it has no
   * documents. Changing a chunk setting queues the existing documents to be chunked again.
   *
   * @param id - The base's id.
   * @param input - The fields to change.
   * @returns The updated base and `reingesting`, how many documents were queued again
   *   because a chunk setting changed.
   * @throws {acruxcoreError} API_ERROR 400 `KB_MODEL_LOCKED` when the model changes on a
   *   base with documents, `KB_KIND_MISMATCH` for a documents-only setting on a tables base;
   *   409 `KB_NAME_TAKEN`.
   */
  async update(id: string, input: UpdateKnowledgeBaseInput): Promise<UpdatedKnowledgeBase> {
    return this.json('PATCH', `/knowledge-bases/${encodeURIComponent(id)}`, input, 'updating knowledge base');
  }

  /**
   * Deletes a knowledge base with all its documents. Agents using it stop searching it.
   *
   * @param id - The base's id.
   * @throws {acruxcoreError} API_ERROR 404 for an unknown base.
   */
  async delete(id: string): Promise<void> {
    await this.empty('DELETE', `/knowledge-bases/${encodeURIComponent(id)}`, 'deleting knowledge base');
  }

  /**
   * Adds one document from text. It is chunked and embedded in the background: poll
   * {@link listDocuments} until its `status` is `ready`.
   *
   * @param id - The base's id.
   * @param doc - A filename (its extension sets the type) and the text, up to 10 MB.
   * @returns The stored document, `pending`.
   * @throws {acruxcoreError} API_ERROR 400 for empty or oversized text.
   */
  async addText(id: string, doc: { filename: string; text: string }): Promise<KnowledgeDocument[]> {
    const res = await this.json<{ data: KnowledgeDocument[] }>('POST', `/knowledge-bases/${encodeURIComponent(id)}/documents`, doc, 'adding document');
    return res.data;
  }

  /**
   * Uploads files, each up to 10 MB. They are sent in requests of at most 10 MB and 20
   * files (a proxy in front of AcruxCore refuses bigger bodies), so a call may make
   * several requests; the documents come back merged, in upload order. Within one request
   * every file is read before any is stored, so one unreadable file stores none of that
   * request's files; files of earlier requests are already stored when a later one fails
   * (check with {@link listDocuments}).
   *
   * @param id - The base's id.
   * @param files - The files; see {@link UploadFile}.
   * @returns The stored documents, `pending`, in upload order.
   * @throws {acruxcoreError} API_ERROR 400 for an unsupported type or an unreadable PDF;
   *   413 for a file over 10 MB (over 11 MB, a proxy's 413 says the body is too large).
   */
  async uploadFiles(id: string, files: UploadFile[]): Promise<KnowledgeDocument[]> {
    const parts = files.map((f) => ({
      filename: f.filename,
      blob: f.data instanceof Blob ? f.data : new Blob([f.data] as ConstructorParameters<typeof Blob>[0], f.contentType ? { type: f.contentType } : undefined),
    }));
    // No files still make one (empty) request, so the API answers it with its own 400.
    const batches: Array<typeof parts> = parts.length === 0 ? [[]] : [];
    let batchBytes = 0;
    for (const part of parts) {
      const last = batches[batches.length - 1];
      if (!last || last.length >= MAX_FILES_PER_UPLOAD_REQUEST || batchBytes + part.blob.size > MAX_UPLOAD_REQUEST_BYTES) {
        batches.push([part]);
        batchBytes = part.blob.size;
      } else {
        last.push(part);
        batchBytes += part.blob.size;
      }
    }
    const stored: KnowledgeDocument[] = [];
    for (const batch of batches) {
      const form = new FormData();
      for (const { filename, blob } of batch) form.append('files', blob, filename);
      const res = await this.json<{ data: KnowledgeDocument[] }>('POST', `/knowledge-bases/${encodeURIComponent(id)}/documents`, form, 'uploading documents');
      stored.push(...res.data);
    }
    return stored;
  }

  /**
   * Lists a base's documents, newest first, with their processing status.
   *
   * @param id - The base's id.
   * @returns The documents.
   * @throws {acruxcoreError} API_ERROR 404 for an unknown base.
   */
  async listDocuments(id: string): Promise<KnowledgeDocument[]> {
    const res = await this.json<{ data: KnowledgeDocument[] }>('GET', `/knowledge-bases/${encodeURIComponent(id)}/documents`, undefined, 'listing documents');
    return res.data;
  }

  /**
   * Deletes a document and its chunks.
   *
   * @param id - The base's id.
   * @param documentId - The document's id.
   * @throws {acruxcoreError} API_ERROR 404 for an unknown document.
   */
  async deleteDocument(id: string, documentId: string): Promise<void> {
    await this.empty('DELETE', `/knowledge-bases/${encodeURIComponent(id)}/documents/${encodeURIComponent(documentId)}`, 'deleting document');
  }

  /**
   * Queues a `failed` document to be chunked and embedded again.
   *
   * @param id - The base's id.
   * @param documentId - The document's id.
   * @returns The document, `pending` again.
   * @throws {acruxcoreError} API_ERROR 409 `DOCUMENT_NOT_FAILED` for a document that did not fail.
   */
  async reprocessDocument(id: string, documentId: string): Promise<KnowledgeDocument> {
    return this.json(
      'POST',
      `/knowledge-bases/${encodeURIComponent(id)}/documents/${encodeURIComponent(documentId)}/reprocess`,
      undefined,
      'reprocessing document',
    );
  }

  /**
   * Searches a base: the query is embedded with the base's model and the closest chunks
   * come back, then optionally reranked and filtered by a decider. This is what an agent's
   * `search_<name>` tool returns to the model. Use {@link searchDetailed} for the dropped
   * chunks and each stage's outcome.
   *
   * @param id - The base's id.
   * @param query - What to look for, in plain words.
   * @param options - `topK` (1–20, default 5), `rerankModelId`, `deciderModelId`, `deciderThreshold`.
   * @returns The kept chunks, best first.
   * @throws {acruxcoreError} API_ERROR 404 for an unknown base, rerank model or decider model;
   *   400 `KB_KIND_MISMATCH` on a tables base, `MODEL_KIND_MISMATCH` for a model of the wrong
   *   kind; a provider error when the embedding call fails. A failing rerank or decide stage
   *   does not throw: it is skipped and reported in `searchDetailed`'s `stages`.
   */
  async search(id: string, query: string, options: KnowledgeSearchOptions = {}): Promise<KnowledgeSearchHit[]> {
    return (await this.searchDetailed(id, query, options)).hits;
  }

  /**
   * Like {@link search}, but also returns the chunks the decider dropped and whether the
   * rerank and decide stages ran.
   *
   * @param id - The base's id.
   * @param query - What to look for, in plain words.
   * @param options - As for {@link search}.
   * @returns `{ hits, dropped, stages }`.
   * @throws {acruxcoreError} As {@link search}.
   */
  async searchDetailed(id: string, query: string, options: KnowledgeSearchOptions = {}): Promise<KnowledgeSearchResult> {
    const body: Record<string, unknown> = { query };
    if (options.topK !== undefined) body.topK = options.topK;
    if (options.rerankModelId !== undefined) body.rerankModelId = options.rerankModelId;
    if (options.deciderModelId !== undefined) body.deciderModelId = options.deciderModelId;
    if (options.deciderThreshold !== undefined) body.deciderThreshold = options.deciderThreshold;
    const res = await this.json<{ data: KnowledgeSearchHit[]; dropped?: KnowledgeSearchHit[]; stages?: KnowledgeSearchResult['stages'] }>(
      'POST',
      `/knowledge-bases/${encodeURIComponent(id)}/search`,
      body,
      'searching knowledge base',
    );
    return { hits: res.data, dropped: res.dropped ?? [], stages: res.stages ?? {} };
  }

  /**
   * Fetches one document with its full text (for a table, the CSV text).
   *
   * @param id - The base's id.
   * @param documentId - The document's id.
   * @returns The document and its `text`.
   * @throws {acruxcoreError} API_ERROR 404 for an unknown document.
   */
  async getDocument(id: string, documentId: string): Promise<KnowledgeDocumentWithText> {
    return this.json('GET', this.docPath(id, documentId), undefined, 'fetching document');
  }

  /**
   * Renames a document, replaces its text, or both. New text is re-chunked and re-embedded
   * in the background; until then search uses the previous version.
   *
   * @param id - The base's id.
   * @param documentId - The document's id.
   * @param input - `filename`, `text`, or both.
   * @returns The document without its text.
   * @throws {acruxcoreError} API_ERROR 409 `DOCUMENT_BUSY` while its first ingest runs; 400 for empty input.
   */
  async updateDocument(id: string, documentId: string, input: { filename?: string; text?: string }): Promise<KnowledgeDocument> {
    return this.json('PATCH', this.docPath(id, documentId), input, 'updating document');
  }

  /**
   * Lists a document's chunks in order.
   *
   * @param id - The base's id.
   * @param documentId - The document's id.
   * @returns The chunks, without vectors.
   * @throws {acruxcoreError} API_ERROR 404 for an unknown document.
   */
  async listChunks(id: string, documentId: string): Promise<KnowledgeChunk[]> {
    return (await this.json<{ data: KnowledgeChunk[] }>('GET', `${this.docPath(id, documentId)}/chunks`, undefined, 'listing chunks')).data;
  }

  /**
   * Replaces one chunk's text; it is embedded again and marked `edited`.
   *
   * @param id - The base's id.
   * @param documentId - The document's id.
   * @param chunkId - The chunk's id.
   * @param content - The new text, 1–20000 characters.
   * @returns The updated chunk.
   * @throws {acruxcoreError} API_ERROR 404 for an unknown chunk; 400 for empty content.
   */
  async updateChunk(id: string, documentId: string, chunkId: string, content: string): Promise<KnowledgeChunk> {
    return this.json('PATCH', `${this.docPath(id, documentId)}/chunks/${encodeURIComponent(chunkId)}`, { content }, 'updating chunk');
  }

  /**
   * Deletes one chunk.
   *
   * @param id - The base's id.
   * @param documentId - The document's id.
   * @param chunkId - The chunk's id.
   * @throws {acruxcoreError} API_ERROR 404 for an unknown chunk.
   */
  async deleteChunk(id: string, documentId: string, chunkId: string): Promise<void> {
    await this.empty('DELETE', `${this.docPath(id, documentId)}/chunks/${encodeURIComponent(chunkId)}`, 'deleting chunk');
  }

  /**
   * Reads a page of a table's rows (tables bases).
   *
   * @param id - The base's id.
   * @param documentId - The table's document id.
   * @param options - `limit` 1–200 (default 50) and `offset` (default 0).
   * @returns The columns, rows and the `contentHash` to pass as `expectedHash` when editing.
   * @throws {acruxcoreError} API_ERROR 400 `KB_KIND_MISMATCH` on a documents base.
   */
  async listRows(id: string, documentId: string, options: { limit?: number; offset?: number } = {}): Promise<TableRowsPage> {
    const qs = new URLSearchParams();
    if (options.limit !== undefined) qs.set('limit', String(options.limit));
    if (options.offset !== undefined) qs.set('offset', String(options.offset));
    const q = qs.toString(); // not `qs.size`: missing before Node 18.16
    const suffix = q ? `?${q}` : '';
    return this.json('GET', `${this.docPath(id, documentId)}/rows${suffix}`, undefined, 'listing rows');
  }

  /**
   * Appends a row to a table.
   *
   * @param id - The base's id.
   * @param documentId - The table's document id.
   * @param values - Column name to value (text, number, boolean or null).
   * @param expectedHash - The `contentHash` you last read.
   * @returns The table's document, with its new `contentHash` and `rowCount`.
   * @throws {acruxcoreError} API_ERROR 409 `TABLE_CHANGED` when the table changed since
   *   `expectedHash`; 400 `ROW_INVALID` for unknown columns or wrong types.
   */
  async addRow(id: string, documentId: string, values: Record<string, unknown>, expectedHash: string): Promise<KnowledgeDocument> {
    return this.json('POST', `${this.docPath(id, documentId)}/rows`, { values, expectedHash }, 'adding row');
  }

  /**
   * Changes a row of a table.
   *
   * @param id - The base's id.
   * @param documentId - The table's document id.
   * @param rowNumber - The 0-based row position.
   * @param values - Column name to new value.
   * @param expectedHash - The `contentHash` you last read.
   * @returns The table's document, with its new `contentHash`.
   * @throws {acruxcoreError} API_ERROR 409 `TABLE_CHANGED`; 400 `ROW_INVALID`.
   */
  async updateRow(id: string, documentId: string, rowNumber: number, values: Record<string, unknown>, expectedHash: string): Promise<KnowledgeDocument> {
    return this.json('PATCH', `${this.docPath(id, documentId)}/rows/${rowNumber}`, { values, expectedHash }, 'updating row');
  }

  /**
   * Deletes a row of a table.
   *
   * @param id - The base's id.
   * @param documentId - The table's document id.
   * @param rowNumber - The 0-based row position.
   * @param expectedHash - The `contentHash` you last read.
   * @returns The table's document, with its new `contentHash` and `rowCount`.
   * @throws {acruxcoreError} API_ERROR 409 `TABLE_CHANGED`; 400 `ROW_INVALID` for a missing row.
   */
  async deleteRow(id: string, documentId: string, rowNumber: number, expectedHash: string): Promise<KnowledgeDocument> {
    return this.json(
      'DELETE',
      `${this.docPath(id, documentId)}/rows/${rowNumber}?expectedHash=${encodeURIComponent(expectedHash)}`,
      undefined,
      'deleting row',
    );
  }

  /**
   * Runs one read-only SQL `SELECT` across a tables base's tables (the same call an agent's
   * `query_<name>` tool makes).
   *
   * @param id - The base's id.
   * @param sql - One `SELECT` or `WITH … SELECT`, up to 20000 characters.
   * @returns Up to 200 rows; `truncated` says more existed.
   * @throws {acruxcoreError} API_ERROR 400 `SQL_NOT_SELECT` or `SQL_ERROR`, `KB_KIND_MISMATCH`
   *   on a documents base; 408 `SQL_TIMEOUT`; 503 `SQL_BUSY`.
   */
  async query(id: string, sql: string): Promise<SqlResult> {
    return this.json('POST', `/knowledge-bases/${encodeURIComponent(id)}/query`, { sql }, 'querying tables');
  }

  private docPath(id: string, documentId: string): string {
    return `/knowledge-bases/${encodeURIComponent(id)}/documents/${encodeURIComponent(documentId)}`;
  }

  private async json<T>(method: string, path: string, body: object | undefined, context: string): Promise<T> {
    const response = await this.client._request(method, path, body, context);
    return (await this.client._parseJsonOrThrow(response, context)) as T;
  }

  private async empty(method: string, path: string, context: string): Promise<void> {
    const response = await this.client._request(method, path, undefined, context);
    if (!response.ok) await this.client._parseJsonOrThrow(response, context);
  }
}
