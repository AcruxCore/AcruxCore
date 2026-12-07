import { z } from 'zod';
import type { AcruxCoreClient } from '../client';
import { AcruxCoreApiError } from '../errors';
import { okResult } from '../format';
import { resolveKnowledgeBaseRef, resolveModelRef } from '../refs';
import { defineTool, type AnyToolDefinition } from './types';

/** A knowledge-base reference accepted by every tool here. */
const kbRef = z
  .string()
  .min(1)
  .describe('Knowledge base name or UUID. Names are resolved for you.');

/** A document id inside a knowledge base. */
const documentId = z
  .string()
  .uuid()
  .describe('Document UUID, as get_knowledge_base or add_knowledge_document returns it.');

/** Largest file the API accepts, in bytes (10 MB). */
const MAX_DOCUMENT_BYTES = 10 * 1024 * 1024;

/** The fields of a knowledge base this toolset reads. */
interface KnowledgeBaseRow {
  id: string;
  name: string;
  kind: 'documents' | 'tables';
  documentCount?: number;
  chunkCount?: number;
}

/** A document as the API returns it, without its text. */
interface DocumentRow {
  id: string;
  filename: string;
  status: string;
  error: string | null;
}

/**
 * Tools for hosted knowledge bases: collections of documents the platform splits into
 * chunks, embeds, and searches by meaning, or of CSV tables it queries with SQL.
 *
 * The distinction the descriptions must carry: adding a document only queues it. A
 * `documents` base embeds it in the background, so a search straight after an add can
 * miss it until the document's status is `ready`.
 */
export const knowledgeTools: AnyToolDefinition[] = [
  defineTool({
    name: 'list_knowledge_bases',
    title: 'List knowledge bases',
    toolset: 'knowledge',
    readOnlyHint: true,
    description:
      'List the team\'s knowledge bases with their kind ("documents" for text searched by ' +
      'meaning, "tables" for CSV/Excel queried with SQL), embedding model and document and ' +
      'chunk counts.',
    inputSchema: {},
    async handler(_args, { client, config }) {
      const result = await client.get<{ data?: KnowledgeBaseRow[] }>('/knowledge-bases');
      const count = result.data?.length ?? 0;
      return okResult(
        count === 0 ? 'No knowledge bases found.' : `${count} knowledge base(s).`,
        result,
        config.maxTextBytes,
      );
    },
  }),

  defineTool({
    name: 'get_knowledge_base',
    title: 'Get a knowledge base with its documents',
    toolset: 'knowledge',
    readOnlyHint: true,
    description:
      'Read one knowledge base: its settings, every document with its ingest status ' +
      '("pending", "processing", "ready" or "failed", with the error; "needs_content" for ' +
      'a website page the crawler could not read, whose text must be sent with ' +
      'add_knowledge_document and its source_url), and its website sitemap if it has one. ' +
      'Call this after adding documents to see when they are ready to search.',
    inputSchema: { knowledge_base: kbRef },
    async handler({ knowledge_base }, { client, config }) {
      const id = await resolveKnowledgeBaseRef(client, knowledge_base);
      const [base, documents] = await Promise.all([
        client.get<KnowledgeBaseRow>(`/knowledge-bases/${id}`),
        client.get<{ data?: DocumentRow[] }>(`/knowledge-bases/${id}/documents`),
      ]);
      const sitemap = base.kind === 'documents' ? await getSitemapOrNull(client, id) : null;
      const docs = documents.data ?? [];
      const byStatus = countBy(docs.map((doc) => doc.status));
      return okResult(
        `Knowledge base "${base.name}" (${base.kind}) — ${docs.length} document(s)` +
          (docs.length > 0 ? ` [${byStatus}]` : '') +
          '.',
        { knowledgeBase: base, documents: docs, sitemap },
        config.maxTextBytes,
      );
    },
  }),

  defineTool({
    name: 'create_knowledge_base',
    title: 'Create a knowledge base',
    toolset: 'knowledge',
    readOnlyHint: false,
    description:
      'Create a knowledge base. A "documents" base (the default) holds text, Markdown, PDF ' +
      'or Word documents and web pages, split into chunks and embedded with ' +
      'embedding_model, a gateway model of kind "embedding" (see list_models with ' +
      'kind "embedding"). A "tables" base holds CSV or Excel files queried with SQL and ' +
      'takes no model or chunk settings. An agent searches a base by its description, so ' +
      'say what is in it.',
    inputSchema: {
      name: z.string().min(1).max(100).describe('Unique within the team. An agent searches it as search_<name>.'),
      description: z
        .string()
        .max(1000)
        .optional()
        .describe('What the base holds. The agent model reads it to decide when to search.'),
      kind: z
        .enum(['documents', 'tables'])
        .optional()
        .describe('Default "documents".'),
      embedding_model: z
        .string()
        .optional()
        .describe('Required for a documents base: public name or UUID of an embedding model.'),
      chunk_size: z.number().int().min(100).max(2000).optional().describe('Tokens per chunk. Default 500.'),
      chunk_overlap: z
        .number()
        .int()
        .min(0)
        .max(500)
        .optional()
        .describe('Tokens two neighbouring chunks share. Default 50; must be below chunk_size.'),
      chunk_strategy: z
        .enum(['recursive', 'fixed', 'markdown', 'semantic'])
        .optional()
        .describe('How documents are split. Default "recursive".'),
    },
    async handler(args, { client, config }) {
      const kind = args.kind ?? 'documents';
      const body: Record<string, unknown> = { kind, name: args.name };
      if (args.description !== undefined) body.description = args.description;
      if (kind === 'documents') {
        if (!args.embedding_model) {
          throw new AcruxCoreApiError(
            'create_knowledge_base',
            400,
            'VALIDATION_ERROR',
            'A documents knowledge base needs embedding_model: the public name or UUID of an embedding model. list_models with kind "embedding" lists them.',
          );
        }
        body.embeddingModelId = await resolveModelRef(client, args.embedding_model, 'embedding');
        if (args.chunk_size !== undefined) body.chunkSize = args.chunk_size;
        if (args.chunk_overlap !== undefined) body.chunkOverlap = args.chunk_overlap;
        if (args.chunk_strategy !== undefined) body.chunkStrategy = args.chunk_strategy;
      }
      const created = await client.post<KnowledgeBaseRow>('/knowledge-bases', body);
      return okResult(
        `Created ${kind} knowledge base "${created.name}" (${created.id}).`,
        created,
        config.maxTextBytes,
      );
    },
  }),

  defineTool({
    name: 'update_knowledge_base',
    title: 'Update a knowledge base',
    toolset: 'knowledge',
    readOnlyHint: false,
    description:
      'Rename a knowledge base or change its description, embedding model or chunk ' +
      'settings. The embedding model can change only while the base has no documents; ' +
      'on a base with documents a different model is refused (KB_MODEL_LOCKED), so ' +
      'delete its documents first or create a new base. Changing a chunk setting ' +
      're-ingests every document, which re-embeds them at the model\'s price.',
    inputSchema: {
      knowledge_base: kbRef,
      name: z.string().min(1).max(100).optional(),
      description: z.string().max(1000).optional(),
      embedding_model: z.string().optional().describe('Public name or UUID of an embedding model.'),
      chunk_size: z.number().int().min(100).max(2000).optional(),
      chunk_overlap: z.number().int().min(0).max(500).optional(),
      chunk_strategy: z.enum(['recursive', 'fixed', 'markdown', 'semantic']).optional(),
    },
    async handler({ knowledge_base, ...args }, { client, config }) {
      const id = await resolveKnowledgeBaseRef(client, knowledge_base);
      const body: Record<string, unknown> = {};
      if (args.name !== undefined) body.name = args.name;
      if (args.description !== undefined) body.description = args.description;
      if (args.embedding_model !== undefined) {
        body.embeddingModelId = await resolveModelRef(client, args.embedding_model, 'embedding');
      }
      if (args.chunk_size !== undefined) body.chunkSize = args.chunk_size;
      if (args.chunk_overlap !== undefined) body.chunkOverlap = args.chunk_overlap;
      if (args.chunk_strategy !== undefined) body.chunkStrategy = args.chunk_strategy;
      const updated = await client.patch<KnowledgeBaseRow & { reingesting?: number }>(
        `/knowledge-bases/${id}`,
        body,
      );
      const reingest = updated.reingesting ? ` Re-ingesting ${updated.reingesting} document(s).` : '';
      return okResult(`Updated knowledge base "${updated.name}".${reingest}`, updated, config.maxTextBytes);
    },
  }),

  defineTool({
    name: 'add_knowledge_document',
    title: 'Add a document to a knowledge base',
    toolset: 'knowledge',
    readOnlyHint: false,
    description:
      'Store one document in a knowledge base. Send exactly one of: `text` (plain text or ' +
      'Markdown; for a tables base, CSV text with a header row) or `content_base64` (a ' +
      'file\'s bytes, for a PDF, Word, Excel or other binary file). Up to 10 MB. With ' +
      '`source_url` the text is a web page: a document with that URL already in the base ' +
      'is replaced, not duplicated. A documents base embeds the document in the ' +
      'background; it is searchable once get_knowledge_base shows it "ready".',
    inputSchema: {
      knowledge_base: kbRef,
      filename: z
        .string()
        .min(1)
        .max(255)
        .optional()
        .describe(
          'Name with an extension that says the type, e.g. "refunds.md", "manual.pdf", ' +
            '"prices.csv". Required unless source_url is given.',
        ),
      text: z.string().optional().describe('The document\'s text.'),
      content_base64: z.string().optional().describe('The file\'s bytes, base64-encoded.'),
      source_url: z
        .string()
        .url()
        .optional()
        .describe('The web page this text came from. Only with `text` on a documents base.'),
    },
    async handler({ knowledge_base, filename, text, content_base64, source_url }, { client, config }) {
      if ((text === undefined) === (content_base64 === undefined)) {
        throw new AcruxCoreApiError(
          'add_knowledge_document',
          400,
          'VALIDATION_ERROR',
          'Send exactly one of `text` or `content_base64`.',
        );
      }
      const id = await resolveKnowledgeBaseRef(client, knowledge_base);
      const base = await client.get<KnowledgeBaseRow>(`/knowledge-bases/${id}`);

      let result: { data?: DocumentRow[] };
      // The API reads pasted text only into a documents base; a table, or any file's
      // bytes, goes through the same multipart upload the dashboard uses.
      if (text !== undefined && base.kind === 'documents') {
        const body: Record<string, unknown> = { text };
        if (filename !== undefined) body.filename = filename;
        if (source_url !== undefined) body.sourceUrl = source_url;
        result = await client.post(`/knowledge-bases/${id}/documents`, body);
      } else {
        if (!filename) {
          throw new AcruxCoreApiError(
            'add_knowledge_document',
            400,
            'VALIDATION_ERROR',
            'filename is required for a file or a table, e.g. "prices.csv".',
          );
        }
        if (source_url !== undefined) {
          throw new AcruxCoreApiError(
            'add_knowledge_document',
            400,
            'VALIDATION_ERROR',
            'source_url goes only with `text` on a documents base.',
          );
        }
        const bytes =
          content_base64 !== undefined
            ? Buffer.from(content_base64, 'base64')
            : Buffer.from(text ?? '', 'utf8');
        if (bytes.length > MAX_DOCUMENT_BYTES) {
          throw new AcruxCoreApiError(
            'add_knowledge_document',
            413,
            'PAYLOAD_TOO_LARGE',
            `The document is ${bytes.length} bytes; the limit is 10 MB.`,
          );
        }
        const form = new FormData();
        form.append('files', new Blob([bytes]), filename);
        result = await client.post(`/knowledge-bases/${id}/documents`, form);
      }

      const docs = result.data ?? [];
      const lines = docs.map((doc) => `"${doc.filename}" is ${doc.status}${doc.error ? `: ${doc.error}` : ''}`);
      return okResult(
        `Added to "${base.name}": ${lines.join('; ') || 'no documents'}.`,
        result,
        config.maxTextBytes,
      );
    },
  }),

  defineTool({
    name: 'get_knowledge_document',
    title: 'Get a knowledge document with its text',
    toolset: 'knowledge',
    readOnlyHint: true,
    description:
      'Read one document of a knowledge base, with its full extracted text and ingest ' +
      'status. Set include_chunks to also see how it was split.',
    inputSchema: {
      knowledge_base: kbRef,
      document_id: documentId,
      include_chunks: z.boolean().optional().describe('Also return the document\'s chunks.'),
    },
    async handler({ knowledge_base, document_id, include_chunks }, { client, config }) {
      const id = await resolveKnowledgeBaseRef(client, knowledge_base);
      const [document, chunks] = await Promise.all([
        client.get<DocumentRow>(`/knowledge-bases/${id}/documents/${document_id}`),
        include_chunks
          ? client.get<{ data?: unknown[] }>(`/knowledge-bases/${id}/documents/${document_id}/chunks`)
          : Promise.resolve(undefined),
      ]);
      return okResult(
        `Document "${document.filename}" — ${document.status}.`,
        chunks ? { document, chunks: chunks.data ?? [] } : document,
        config.maxTextBytes,
      );
    },
  }),

  defineTool({
    name: 'search_knowledge_base',
    title: 'Search a knowledge base',
    toolset: 'knowledge',
    // Not read-only: each search embeds the query through the gateway, which costs money
    // and counts against rate limits, just as run_prompt does.
    readOnlyHint: false,
    description:
      'Search a documents knowledge base by meaning and return the closest chunks with ' +
      'their cosine score, filename and source URL. This is the same search an agent runs, ' +
      'so use it to check what an agent will find. Optionally rerank the hits with a ' +
      '"rerank" model or filter them with a "decision" model.',
    inputSchema: {
      knowledge_base: kbRef,
      query: z.string().min(1).max(2000),
      top_k: z.number().int().min(1).max(20).optional().describe('Chunks to return. Default 5.'),
      rerank_model: z.string().optional().describe('Public name or UUID of a rerank model.'),
      decider_model: z.string().optional().describe('Public name or UUID of a decision model.'),
      decider_threshold: z
        .number()
        .min(0)
        .max(1)
        .optional()
        .describe('Chunks the decider rates below this are dropped. Default 0.5.'),
    },
    async handler({ knowledge_base, query, ...args }, { client, config }) {
      const id = await resolveKnowledgeBaseRef(client, knowledge_base);
      const body: Record<string, unknown> = { query };
      if (args.top_k !== undefined) body.topK = args.top_k;
      if (args.rerank_model !== undefined) {
        body.rerankModelId = await resolveModelRef(client, args.rerank_model, 'rerank');
      }
      if (args.decider_model !== undefined) {
        body.deciderModelId = await resolveModelRef(client, args.decider_model, 'decision');
      }
      if (args.decider_threshold !== undefined) body.deciderThreshold = args.decider_threshold;
      const result = await client.post<{ data?: unknown[]; dropped?: unknown[] }>(
        `/knowledge-bases/${id}/search`,
        body,
      );
      const hits = result.data?.length ?? 0;
      const dropped = result.dropped?.length ? `, ${result.dropped.length} dropped by the decider` : '';
      return okResult(`${hits} hit(s)${dropped}.`, result, config.maxTextBytes);
    },
  }),

  defineTool({
    name: 'query_knowledge_table',
    title: 'Run SQL on a tables knowledge base',
    toolset: 'knowledge',
    readOnlyHint: true,
    description:
      'Run one read-only SQL SELECT (DuckDB dialect) over the tables of a "tables" ' +
      'knowledge base. get_knowledge_base lists each table\'s name and columns.',
    inputSchema: {
      knowledge_base: kbRef,
      sql: z.string().min(1).max(20000).describe('A single SELECT statement.'),
    },
    async handler({ knowledge_base, sql }, { client, config }) {
      const id = await resolveKnowledgeBaseRef(client, knowledge_base);
      const result = await client.post<{ rows?: unknown[]; rowCount?: number }>(
        `/knowledge-bases/${id}/query`,
        { sql },
      );
      const count = result.rowCount ?? result.rows?.length ?? 0;
      return okResult(`${count} row(s).`, result, config.maxTextBytes);
    },
  }),

  defineTool({
    name: 'set_knowledge_sitemap',
    title: 'Point a knowledge base at a website sitemap',
    toolset: 'knowledge',
    readOnlyHint: false,
    description:
      'Set the sitemaps a documents knowledge base reads web pages from: one as url, or several ' +
      'as urls, read in that order under one page limit. A new sitemap, or changed URLs or page ' +
      'limit, queues a full crawl at once; each page becomes a document with its URL. ' +
      'get_knowledge_base shows the crawl\'s progress.',
    inputSchema: {
      knowledge_base: kbRef,
      url: z.string().url().optional().describe('Absolute URL of one sitemap, e.g. https://example.com/sitemap.xml. Send this or urls.'),
      urls: z
        .array(z.string().url())
        .min(1)
        .max(10)
        .optional()
        .describe('Up to 10 sitemap URLs, read in this order. Send this or url.'),
      max_pages: z.number().int().min(1).max(1000).optional().describe('Most pages one crawl reads. Default 200.'),
      refresh_hours: z
        .union([z.literal(24), z.literal(168), z.null()])
        .optional()
        .describe('Re-crawl daily (24), weekly (168), or only when asked (null).'),
    },
    async handler({ knowledge_base, url, urls, max_pages, refresh_hours }, { client, config }) {
      const id = await resolveKnowledgeBaseRef(client, knowledge_base);
      // The API refuses both or neither, with a message that says so.
      const body: Record<string, unknown> = {};
      if (url !== undefined) body.url = url;
      if (urls !== undefined) body.urls = urls;
      if (max_pages !== undefined) body.maxPages = max_pages;
      if (refresh_hours !== undefined) body.refreshHours = refresh_hours;
      const sitemap = await client.put<{ status?: string }>(`/knowledge-bases/${id}/sitemap`, body);
      return okResult(`Sitemap set to ${(urls ?? [url]).join(', ')}; crawl ${sitemap.status ?? 'state unknown'}.`, sitemap, config.maxTextBytes);
    },
  }),

  defineTool({
    name: 'crawl_knowledge_sitemap',
    title: 'Crawl a knowledge base\'s sitemap now',
    toolset: 'knowledge',
    readOnlyHint: false,
    description:
      'Crawl the sitemap of a documents knowledge base now. By default only new pages and ' +
      'pages with a newer <lastmod> are fetched; full re-fetches every page.',
    inputSchema: {
      knowledge_base: kbRef,
      full: z.boolean().optional().describe('Re-fetch every listed page.'),
    },
    async handler({ knowledge_base, full }, { client, config }) {
      const id = await resolveKnowledgeBaseRef(client, knowledge_base);
      const sitemap = await client.post<{ status?: string }>(
        `/knowledge-bases/${id}/sitemap/crawl`,
        full === undefined ? {} : { full },
      );
      return okResult(`Crawl ${sitemap.status ?? 'requested'}.`, sitemap, config.maxTextBytes);
    },
  }),
];

/**
 * Reads a base's sitemap, or null when it has none.
 *
 * @param client - REST client.
 * @param id - Knowledge base UUID.
 * @returns The sitemap, or null on a 404.
 * @throws {AcruxCoreApiError} Any failure other than "no sitemap".
 */
async function getSitemapOrNull(
  client: AcruxCoreClient,
  id: string,
): Promise<unknown> {
  try {
    return (await client.get<unknown>(`/knowledge-bases/${id}/sitemap`)) ?? null;
  } catch (error) {
    if (error instanceof AcruxCoreApiError && error.status === 404) return null;
    throw error;
  }
}

/**
 * Counts equal strings, for a one-line summary such as `ready 3, failed 1`.
 *
 * @param values - Strings to count.
 * @returns `value count` pairs joined by commas, in first-seen order.
 */
function countBy(values: string[]): string {
  const counts = new Map<string, number>();
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
  return [...counts].map(([value, count]) => `${value} ${count}`).join(', ');
}
