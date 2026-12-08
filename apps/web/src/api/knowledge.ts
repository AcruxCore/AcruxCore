import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError, responseError } from './client';
import { keys } from './queryClient';

/** What a base holds: text searched by meaning, or tables queried with SQL. */
export type KnowledgeBaseKind = 'documents' | 'tables';

/** How a documents base splits text into chunks (the API's `chunkStrategy`). */
export type ChunkStrategy = 'recursive' | 'fixed' | 'markdown' | 'semantic';

/** A hosted knowledge base (phase 6). */
export interface KnowledgeBase {
  id: string;
  /** `documents` bases hold text; `tables` bases hold CSV/XLSX tables. Absent on older API builds, read as `documents`. */
  kind?: KnowledgeBaseKind;
  name: string;
  description: string;
  /** Null for a tables base, which has no embedding model. */
  embeddingModelId: string | null;
  /** The embedding model's public name; null for a tables base. */
  embeddingModel: string | null;
  /** True when the base embeds on the free model, so the free page and document limits apply to it. Absent on older API builds. */
  onFreeModel?: boolean;
  /** Null for a tables base. */
  dimensions: number | null;
  /** Absent on older API builds, read as `recursive`. */
  chunkStrategy?: ChunkStrategy;
  chunkSize: number;
  chunkOverlap: number;
  documentCount: number;
  chunkCount: number;
  createdAt: string;
  updatedAt: string;
}

/** Where a document is in ingestion. `needs_content`: a website page whose text the crawler could not read. */
export type KnowledgeDocumentStatus = 'pending' | 'processing' | 'ready' | 'failed' | 'needs_content';

/** Where a document's text came from: a file or pasted text, the sitemap crawler, or a push for a URL. */
export type KnowledgeDocumentSource = 'upload' | 'sitemap' | 'push';

/** A document inside a knowledge base (the list never carries its text). */
export interface KnowledgeDocument {
  id: string;
  knowledgeBaseId: string;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  status: KnowledgeDocumentStatus;
  error: string | null;
  chunkCount: number;
  /** True while a failed re-embed leaves search on the last good version. */
  searchUsesPreviousVersion?: boolean;
  contentHash?: string | null;
  tableName?: string | null;
  /** A table's columns; null on a documents base. */
  columns?: SqlColumn[] | null;
  rowCount?: number | null;
  /** Absent on older API builds, read as `upload`. */
  source?: KnowledgeDocumentSource;
  /** The web page this document is; null for an upload. */
  sourceUrl?: string | null;
  /** When the crawler last fetched the page. */
  fetchedAt?: string | null;
  createdAt: string;
  updatedAt: string;
}

/** What the last finished crawl did. */
export interface CrawlSummary {
  listed: number;
  /** Listed pages with no `<lastmod>`: a scheduled refresh never updates them. */
  withoutLastmod: number;
  added: number;
  updated: number;
  unchanged: number;
  skipped: number;
  removed: number;
  needsContent: number;
  failed: number;
}

/** A documents base's website sitemap. */
export interface KnowledgeSitemap {
  knowledgeBaseId: string;
  /** The sitemap URLs, read in this order. */
  urls: string[];
  /** The first of `urls`. */
  url: string;
  maxPages: number;
  /** 24, 168, or null for only when asked. */
  refreshHours: number | null;
  status: 'idle' | 'queued' | 'running';
  requestedAt: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  lastError: string | null;
  lastSummary: CrawlSummary | null;
  /** `free_plan` when the last crawl left new pages out because of the free plan's page limit. */
  limitedBy: 'free_plan' | null;
}

/** One document with its full text (the single-document route sends it). */
export interface KnowledgeDocumentDetail extends KnowledgeDocument {
  text: string;
}

/** One chunk of a document. */
export interface KnowledgeChunk {
  id: string;
  position: number;
  content: string;
  tokenCount: number;
  /** True once someone changed this chunk by hand. */
  edited: boolean;
}

/** One search result. */
export interface KbSearchHit {
  chunkId: string;
  documentId: string;
  filename: string;
  content: string;
  /** 1 − cosine distance; higher is closer. */
  score: number;
  /** The reranker's relevance score, when the rerank stage ran. */
  rerankScore?: number;
  /** The decision model's probability that the chunk is relevant, when the decide stage ran. */
  decision?: number;
}

/** What one search stage did; a failed stage was skipped and the search went on without it. */
export interface KbSearchStage {
  ok: boolean;
  error?: string;
}

/** A search's outcome: the hits kept, the ones the decision model dropped, and each stage. */
export interface KbSearchResult {
  data: KbSearchHit[];
  dropped: KbSearchHit[];
  stages: { rerank?: KbSearchStage; decide?: KbSearchStage };
}

/** How a base is searched; lives on an agent's attachment, and the search endpoint takes it to try first. */
export interface QuerySettings {
  /** Results to return, 1–20. */
  topK: number;
  /** A gateway model of kind `rerank` (on the team's Jina, Cohere or OpenRouter connection), or null for none. */
  rerankModelId: string | null;
  /** A gateway model that drops irrelevant chunks, or null for none. */
  deciderModelId: string | null;
  /** Chunks rated below this probability (0–1) are dropped. */
  deciderThreshold: number;
}

/** Body of `POST /knowledge-bases`: a documents base needs a model; a tables base only a name. */
export type CreateKnowledgeBaseInput =
  | {
      kind: 'documents';
      name: string;
      description?: string;
      embeddingModelId: string;
      chunkStrategy?: ChunkStrategy;
      chunkSize?: number;
      chunkOverlap?: number;
    }
  | { kind: 'tables'; name: string; description?: string };

/** Body of `PATCH /knowledge-bases/:id`. Model and chunk fields are refused on a tables base. */
export interface UpdateKnowledgeBaseInput {
  name?: string;
  description?: string;
  embeddingModelId?: string;
  chunkStrategy?: ChunkStrategy;
  chunkSize?: number;
  chunkOverlap?: number;
}

/** One column of a table or query result, with DuckDB's type name (`BIGINT`, `VARCHAR` …). */
export interface SqlColumn {
  name: string;
  type: string;
}

/** A SQL result: at most 200 rows; large integers and wide decimals arrive as strings. */
export interface SqlResult {
  columns: SqlColumn[];
  rows: unknown[][];
  /** Rows the query produced in total, before the cap and offset. */
  rowCount: number;
  /** True when rows past the returned page exist. */
  truncated: boolean;
}

/** One page of a table, with the hash a row edit sends back as `expectedHash`. */
export interface TableRowsPage extends SqlResult {
  contentHash: string;
}

/** Rows per page in the table view. */
export const TABLE_PAGE_SIZE = 50;

/**
 * @param docs - A base's documents.
 * @returns Whether any is still being ingested, so the list should keep polling.
 */
export function hasDocumentsInFlight(docs: KnowledgeDocument[] | undefined): boolean {
  return (docs ?? []).some((d) => d.status === 'pending' || d.status === 'processing');
}

/**
 * List the team's knowledge bases. Any role. Refetched on every return to the window (the app
 * default is off, with a 15 s stale time), so document counts on the agent builder's cards
 * follow an upload made in another tab.
 */
export function useKnowledgeBases() {
  return useQuery({
    queryKey: keys.knowledgeBases,
    queryFn: async () => (await api<{ data: KnowledgeBase[] }>('/knowledge-bases')).data,
    refetchOnWindowFocus: 'always',
  });
}

/** One knowledge base. */
export function useKnowledgeBase(id: string) {
  return useQuery({
    queryKey: keys.knowledgeBase(id),
    queryFn: () => api<KnowledgeBase>(`/knowledge-bases/${id}`),
    enabled: !!id,
  });
}

/** Create a knowledge base; the server embeds a probe to check the model (editor+). */
export function useCreateKnowledgeBase() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: CreateKnowledgeBaseInput) => api<KnowledgeBase>('/knowledge-bases', { method: 'POST', body }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['knowledge'] }),
  });
}

/**
 * Update a knowledge base (editor+). The result's `reingesting` counts the documents queued
 * again because the chunking method, size or overlap changed.
 */
export function useUpdateKnowledgeBase(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: UpdateKnowledgeBaseInput) =>
      api<KnowledgeBase & { reingesting: number }>(`/knowledge-bases/${id}`, { method: 'PATCH', body }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['knowledge'] }),
  });
}

/** Delete a knowledge base with all its documents (editor+). */
export function useDeleteKnowledgeBase() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api<void>(`/knowledge-bases/${id}`, { method: 'DELETE' }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['knowledge'] }),
  });
}

/** A base's documents; polls every 2 s while any is pending or processing. */
export function useKnowledgeDocuments(kbId: string) {
  return useQuery({
    queryKey: keys.knowledgeDocuments(kbId),
    queryFn: async () => (await api<{ data: KnowledgeDocument[] }>(`/knowledge-bases/${kbId}/documents`)).data,
    enabled: !!kbId,
    refetchInterval: (query) => (hasDocumentsInFlight(query.state.data) ? 2000 : false),
  });
}

/**
 * Upload files as `multipart/form-data` (field `files`). Separate from `api()`, which
 * only sends JSON.
 *
 * @throws {ApiError} The server's error, e.g. 400 `NO_TEXT_EXTRACTED` or 413.
 */
async function uploadFiles(kbId: string, files: File[]): Promise<KnowledgeDocument[]> {
  const form = new FormData();
  for (const f of files) form.append('files', f, f.name);
  const res = await fetch(`/api/v1/knowledge-bases/${kbId}/documents`, { method: 'POST', body: form, credentials: 'same-origin' });
  if (!res.ok) throw await responseError(res, 'Upload failed');
  return ((await res.json()) as { data: KnowledgeDocument[] }).data;
}

/** What a multi-file upload added, and each file that was refused with the reason. */
export interface UploadOutcome {
  added: KnowledgeDocument[];
  /** `code` is the API's error code, when the server refused the file (e.g. `FREE_PLAN_LIMIT`). */
  failed: Array<{ name: string; message: string; code?: string }>;
}

/**
 * Uploads files one request at a time. One request per file keeps each body under the
 * proxy's limit (nginx allows one 10 MB document plus its multipart envelope), and one bad
 * file no longer takes the others down with it.
 *
 * @param files - The files to send, in order.
 * @param send - Uploads one batch; injectable so the sequencing is testable.
 * @returns The documents added and the files refused.
 */
export async function uploadOneByOne(
  files: File[],
  send: (batch: File[]) => Promise<KnowledgeDocument[]>,
): Promise<UploadOutcome> {
  const outcome: UploadOutcome = { added: [], failed: [] };
  for (const file of files) {
    try {
      outcome.added.push(...(await send([file])));
    } catch (err) {
      outcome.failed.push({ name: file.name, message: (err as Error).message, ...(err instanceof ApiError ? { code: err.code } : {}) });
    }
  }
  return outcome;
}

/** Upload files into a base (editor+), one request per file. */
export function useUploadDocuments(kbId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (files: File[]) => uploadOneByOne(files, (batch) => uploadFiles(kbId, batch)),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['knowledge'] }),
  });
}

/** Add pasted text as a document (editor+). */
export function useAddTextDocument(kbId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: { filename: string; text: string }) =>
      api<{ data: KnowledgeDocument[] }>(`/knowledge-bases/${kbId}/documents`, { method: 'POST', body }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['knowledge'] }),
  });
}

/**
 * A base's sitemap, or null when it has none. Polls every 3 s while a crawl is queued or
 * running, and refreshes the document list each time, so new pages appear as they are read.
 */
export function useSitemap(kbId: string) {
  const qc = useQueryClient();
  return useQuery({
    queryKey: keys.knowledgeSitemap(kbId),
    queryFn: async () => {
      const sitemap = await api<KnowledgeSitemap | null>(`/knowledge-bases/${kbId}/sitemap`);
      void qc.invalidateQueries({ queryKey: keys.knowledgeDocuments(kbId) });
      return sitemap;
    },
    enabled: !!kbId,
    refetchInterval: (query) => (query.state.data && query.state.data.status !== 'idle' ? 3000 : false),
  });
}

/** Save the base's sitemaps (editor+). A changed URL list or page limit starts a full crawl. */
export function useSaveSitemap(kbId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: { urls: string[]; maxPages: number; refreshHours: number | null }) =>
      api<KnowledgeSitemap>(`/knowledge-bases/${kbId}/sitemap`, { method: 'PUT', body }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['knowledge'] }),
  });
}

/** Ask for a crawl (editor+); `full` re-fetches every page. */
export function useCrawlSitemap(kbId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (full: boolean) => api<KnowledgeSitemap>(`/knowledge-bases/${kbId}/sitemap/crawl`, { method: 'POST', body: { full } }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['knowledge'] }),
  });
}

/** Remove the sitemap and the pages it added (editor+). */
export function useDeleteSitemap(kbId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api<void>(`/knowledge-bases/${kbId}/sitemap`, { method: 'DELETE' }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['knowledge'] }),
  });
}

/** Delete a document and its chunks (editor+). */
export function useDeleteDocument(kbId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (docId: string) => api<void>(`/knowledge-bases/${kbId}/documents/${docId}`, { method: 'DELETE' }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['knowledge'] }),
  });
}

/** Queue a failed document again (editor+). */
export function useReprocessDocument(kbId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (docId: string) =>
      api<KnowledgeDocument>(`/knowledge-bases/${kbId}/documents/${docId}/reprocess`, { method: 'POST' }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['knowledge'] }),
  });
}

/**
 * Search a base. Embeds the query, so it needs editor+ like a gateway call. Any settings
 * sent override the defaults, so unsaved settings can be tried before an agent keeps them.
 *
 * @throws {ApiError} 400 `MODEL_KIND_MISMATCH` for a rerank or decision model of the wrong kind,
 *   404 for one that is not the team's.
 */
export function useKbSearch(kbId: string) {
  return useMutation({
    mutationFn: (body: { query: string } & Partial<QuerySettings>) =>
      api<KbSearchResult>(`/knowledge-bases/${kbId}/search`, { method: 'POST', body }),
  });
}

/**
 * One page of a table's rows; `rowNumber` of row `i` is `offset + i`.
 *
 * @param offset - Rows to skip, a multiple of {@link TABLE_PAGE_SIZE}.
 */
export function useTableRows(kbId: string, docId: string, offset: number) {
  return useQuery({
    queryKey: keys.knowledgeRows(kbId, docId, offset),
    queryFn: () =>
      api<TableRowsPage>(`/knowledge-bases/${kbId}/documents/${docId}/rows`, { query: { limit: TABLE_PAGE_SIZE, offset } }),
    enabled: !!kbId && !!docId,
  });
}

/** A row change: add one, change the named columns of one, or remove one. */
export type RowChange =
  | { op: 'add'; values: Record<string, unknown>; expectedHash: string }
  | { op: 'update'; rowNumber: number; values: Record<string, unknown>; expectedHash: string }
  | { op: 'delete'; rowNumber: number; expectedHash: string };

/**
 * Add, change or remove one row of a table (editor+). Every change carries the
 * `contentHash` the page last read, so two editors cannot overwrite each other.
 *
 * @throws {ApiError} 409 `TABLE_CHANGED` when the table changed since that read; 400
 *   `ROW_INVALID` when a value does not fit its column.
 */
export function useEditTableRow(kbId: string, docId: string) {
  const qc = useQueryClient();
  const base = `/knowledge-bases/${kbId}/documents/${docId}/rows`;
  return useMutation({
    mutationFn: (change: RowChange) => {
      if (change.op === 'add') return api<KnowledgeDocument>(base, { method: 'POST', body: { values: change.values, expectedHash: change.expectedHash } });
      if (change.op === 'update') {
        return api<KnowledgeDocument>(`${base}/${change.rowNumber}`, {
          method: 'PATCH',
          body: { values: change.values, expectedHash: change.expectedHash },
        });
      }
      return api<KnowledgeDocument>(`${base}/${change.rowNumber}`, { method: 'DELETE', query: { expectedHash: change.expectedHash } });
    },
    onSettled: () => qc.invalidateQueries({ queryKey: ['knowledge'] }),
  });
}

/**
 * Run one SELECT over a tables base's tables. Read-only, so any role.
 *
 * @throws {ApiError} `SQL_NOT_SELECT`, `SQL_ERROR`, `SQL_TIMEOUT` or `SQL_BUSY`.
 */
export function useTablesQuery(kbId: string) {
  return useMutation({
    mutationFn: (sql: string) => api<SqlResult>(`/knowledge-bases/${kbId}/query`, { method: 'POST', body: { sql } }),
  });
}

/** One document with its text; polls every 2 s while it is pending or processing. */
export function useDocument(kbId: string, docId: string) {
  return useQuery({
    queryKey: keys.knowledgeDocument(kbId, docId),
    queryFn: () => api<KnowledgeDocumentDetail>(`/knowledge-bases/${kbId}/documents/${docId}`),
    enabled: !!kbId && !!docId,
    refetchInterval: (query) => (hasDocumentsInFlight(query.state.data ? [query.state.data] : undefined) ? 2000 : false),
  });
}

/**
 * Rename a document or replace its text (editor+). New text sends the document back to
 * `pending` and re-embeds it.
 *
 * @throws {ApiError} 409 `DOCUMENT_BUSY` while it is pending or processing.
 */
export function useUpdateDocument(kbId: string, docId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: { filename?: string; text?: string }) =>
      api<KnowledgeDocument>(`/knowledge-bases/${kbId}/documents/${docId}`, { method: 'PATCH', body }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['knowledge'] }),
  });
}

/**
 * A document's chunks in reading order.
 *
 * @param poll - Refetch every 2 s; pass true while the document is pending or processing,
 *   because a re-embed replaces the chunks without anything else telling the page.
 */
export function useDocumentChunks(kbId: string, docId: string, poll = false) {
  return useQuery({
    refetchInterval: poll ? 2000 : false,
    queryKey: keys.knowledgeChunks(kbId, docId),
    queryFn: async () => (await api<{ data: KnowledgeChunk[] }>(`/knowledge-bases/${kbId}/documents/${docId}/chunks`)).data,
    enabled: !!kbId && !!docId,
  });
}

/**
 * Replace one chunk's text; the server re-embeds it (editor+).
 *
 * @throws {ApiError} 409 `DOCUMENT_BUSY`, or 503 `PROVIDER_ERROR` when embedding fails.
 */
export function useUpdateChunk(kbId: string, docId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ chunkId, content }: { chunkId: string; content: string }) =>
      api<KnowledgeChunk>(`/knowledge-bases/${kbId}/documents/${docId}/chunks/${chunkId}`, { method: 'PATCH', body: { content } }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['knowledge'] }),
  });
}

/**
 * Delete one chunk (editor+).
 *
 * @throws {ApiError} 409 `DOCUMENT_BUSY` while the document is pending or processing.
 */
export function useDeleteChunk(kbId: string, docId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (chunkId: string) =>
      api<void>(`/knowledge-bases/${kbId}/documents/${docId}/chunks/${chunkId}`, { method: 'DELETE' }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['knowledge'] }),
  });
}
