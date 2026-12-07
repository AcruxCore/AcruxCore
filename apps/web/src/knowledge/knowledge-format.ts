import type { ChunkStrategy, CrawlSummary, KnowledgeBaseKind, KnowledgeDocumentStatus } from '@/api';

/** File extensions each kind of base takes, as the API checks them. */
const FILE_TYPES: Record<KnowledgeBaseKind, { exts: string[]; reason: string }> = {
  documents: { exts: ['.txt', '.md', '.pdf', '.docx'], reason: 'only .txt, .md, .pdf and .docx files' },
  tables: { exts: ['.csv', '.xlsx'], reason: 'only .csv and .xlsx files' },
};

/**
 * @param kind - The base's kind.
 * @returns The file picker's `accept` value, e.g. `.csv,.xlsx`.
 */
export function acceptedFileTypes(kind: KnowledgeBaseKind): string {
  return FILE_TYPES[kind].exts.join(',');
}

/** The chunking methods in the order the dialog lists them, with their labels. */
export const CHUNK_STRATEGY_OPTIONS: ReadonlyArray<{ value: ChunkStrategy; label: string }> = [
  { value: 'recursive', label: 'Paragraphs and sentences' },
  { value: 'fixed', label: 'Fixed size' },
  { value: 'markdown', label: 'Markdown headings' },
  { value: 'semantic', label: 'By meaning' },
];

/**
 * @param strategy - A base's chunking method; absent on older API builds.
 * @returns Its label, e.g. `Markdown headings`; `recursive`'s label when absent.
 */
export function chunkStrategyLabel(strategy: ChunkStrategy | undefined): string {
  return (CHUNK_STRATEGY_OPTIONS.find((o) => o.value === strategy) ?? CHUNK_STRATEGY_OPTIONS[0]!).label;
}

/** Largest file the API accepts (10 MB). */
export const MAX_FILE_BYTES = 10 * 1024 * 1024;

/**
 * @param bytes - A size in bytes.
 * @returns e.g. `812 B`, `14.2 KB`, `3.1 MB`.
 */
export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * @param status - A document's ingestion status.
 * @returns The label and badge tone to show for it.
 */
export function documentStatusView(status: KnowledgeDocumentStatus): { label: string; tone: 'default' | 'muted' | 'warn' | 'prod' } {
  switch (status) {
    case 'ready':
      return { label: 'Ready', tone: 'prod' };
    case 'failed':
      return { label: 'Failed', tone: 'warn' };
    case 'needs_content':
      return { label: 'Needs text', tone: 'warn' };
    case 'processing':
      return { label: 'Processing', tone: 'default' };
    default:
      return { label: 'Queued', tone: 'muted' };
  }
}

/**
 * Splits picked or dropped files into ones the API will take and ones it will refuse,
 * so the user hears about a wrong type or an oversize file before anything uploads.
 *
 * @param files - Files from an input or a drop.
 * @param kind - The base's kind: documents take text files, tables take spreadsheets.
 * @returns `ok` to upload and `rejected` with a reason each.
 */
export function partitionFiles(files: File[], kind: KnowledgeBaseKind): { ok: File[]; rejected: Array<{ name: string; reason: string }> } {
  const ok: File[] = [];
  const rejected: Array<{ name: string; reason: string }> = [];
  const { exts, reason } = FILE_TYPES[kind];
  for (const f of files) {
    const ext = f.name.slice(f.name.lastIndexOf('.')).toLowerCase();
    if (!exts.includes(ext)) rejected.push({ name: f.name, reason });
    else if (f.size > MAX_FILE_BYTES) rejected.push({ name: f.name, reason: 'larger than 10 MB' });
    else ok.push(f);
  }
  return { ok, rejected };
}

/**
 * Whether a search can find anything: some document has finished ingesting.
 *
 * Read from the polled document list, not the base's `chunkCount`: the base is fetched
 * once, so its count stays 0 after the worker finishes and the search box would stay
 * disabled until a reload.
 *
 * @param docs - The base's documents, or `undefined` while loading.
 * @returns True when at least one document is `ready`.
 */
export function hasSearchableDocuments(docs: ReadonlyArray<{ status: KnowledgeDocumentStatus }> | undefined): boolean {
  return (docs ?? []).some((d) => d.status === 'ready');
}

/**
 * @param value - One cell of a table or SQL result, as the API sends it (large integers and
 *   wide decimals already arrive as strings).
 * @returns The text to show; null as an empty string, objects as JSON.
 */
export function formatCell(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

/** Minutes a document may stay `pending` or `processing` before it can be reprocessed (matches the API). */
export const STALE_DOCUMENT_MINUTES = 15;

/**
 * @param doc - A document row.
 * @returns True for a `failed` document, or one `pending`/`processing` for more than
 *   {@link STALE_DOCUMENT_MINUTES} since its last update, which the API's reprocess accepts.
 */
export function canReprocess(doc: { status: KnowledgeDocumentStatus; updatedAt: string; source?: string }): boolean {
  // A crawled page is fetched again by the next crawl, and a page with too little text needs
  // its text sent, so neither has anything a retry could fix.
  if (doc.source === 'sitemap' || doc.status === 'needs_content') return false;
  if (doc.status === 'failed') return true;
  if (doc.status === 'ready') return false;
  return Date.now() - new Date(doc.updatedAt).getTime() > STALE_DOCUMENT_MINUTES * 60_000;
}

/**
 * @param s - The last crawl's counts.
 * @returns One line, such as "120 pages listed: 3 added, 110 unchanged"; zero counts are left out.
 *   A `skipped` page reads as "already in this knowledge base": the crawl skips only a URL the
 *   base already holds (unchanged since the last crawl, still indexing, or pushed by the team),
 *   so the bare word "skipped" read as pages left out of the base.
 */
export function crawlSummaryLine(s: CrawlSummary): string {
  const parts = (
    [
      [s.added, 'added'],
      [s.updated, 'updated'],
      [s.unchanged, 'unchanged'],
      [s.skipped, 'already in this knowledge base'],
      [s.removed, 'removed'],
      [s.needsContent, s.needsContent === 1 ? 'needs text' : 'need text'],
      [s.failed, 'failed'],
    ] as const
  )
    .filter(([n]) => n > 0)
    .map(([n, label]) => `${n} ${label}`);
  return `${s.listed} ${s.listed === 1 ? 'page' : 'pages'} listed${parts.length ? `: ${parts.join(', ')}` : ''}`;
}

/**
 * @param s - The last crawl's counts.
 * @returns A warning when listed pages have no `<lastmod>`, which the scheduled refresh never
 *   updates; null when every page has one.
 */
export function lastmodNote(s: CrawlSummary): string | null {
  const n = s.withoutLastmod;
  if (n === 0) return null;
  const tail = (it: string) =>
    `in the sitemap, so the scheduled refresh never updates ${it}. Click Re-crawl whole site to update ${it}.`;
  if (n === s.listed && n > 1) return `None of the ${n} listed pages has a last-modified date (<lastmod>) ${tail('them')}`;
  if (n === 1) return `1 of the ${s.listed} listed pages has no last-modified date (<lastmod>) ${tail('it')}`;
  return `${n} of the ${s.listed} listed pages have no last-modified date (<lastmod>) ${tail('them')}`;
}

/**
 * The count shown beside the Documents heading, so the base's size is visible without counting
 * rows: a crawl's summary only says what that one crawl did.
 *
 * @param docs - Every document of the base, as the documents list returns them (it is not paged).
 * @returns "277 documents: 250 ready, 26 indexing, 1 needs text", with zero counts left out and
 *   `pending` and `processing` counted together as indexing; "2 documents, all ready" when every
 *   one is ready; null for an empty base, which shows its own empty state.
 */
export function documentCountLine(docs: ReadonlyArray<{ status: KnowledgeDocumentStatus }>): string | null {
  if (docs.length === 0) return null;
  const count = (...statuses: KnowledgeDocumentStatus[]) => docs.filter((d) => statuses.includes(d.status)).length;
  const total = `${docs.length} ${docs.length === 1 ? 'document' : 'documents'}`;
  const ready = count('ready');
  if (ready === docs.length) return `${total}, ${docs.length === 1 ? 'ready' : 'all ready'}`;
  const needsText = count('needs_content');
  const parts = (
    [
      [ready, 'ready'],
      [count('pending', 'processing'), 'indexing'],
      [needsText, needsText === 1 ? 'needs text' : 'need text'],
      [count('failed'), 'failed'],
    ] as const
  )
    .filter(([n]) => n > 0)
    .map(([n, label]) => `${n} ${label}`);
  return `${total}: ${parts.join(', ')}`;
}
