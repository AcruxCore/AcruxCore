import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { acruxcore } from '../../src/client';
import type { KnowledgeDocument, KnowledgeSearchHit } from '../../src/knowledge-bases-api';

/**
 * The document and search-hit types match what the API returns for a crawled website
 * page. Typed on purpose (this file is in `tsconfig.test.json`): a status or field the
 * types lack fails `npm run typecheck:test`, not only the assertions below.
 */

const PAGE: KnowledgeDocument = {
  id: 'doc-9',
  knowledgeBaseId: 'kb-1',
  filename: 'https://example.com/pricing',
  mimeType: 'text/markdown',
  sizeBytes: 0,
  // The crawler could not read the page (built with JavaScript); its text must be pushed.
  status: 'needs_content',
  error: null,
  chunkCount: 0,
  contentHash: '',
  searchUsesPreviousVersion: false,
  tableName: null,
  columns: null,
  rowCount: null,
  source: 'sitemap',
  sourceUrl: 'https://example.com/pricing',
  fetchedAt: '2026-12-01T10:00:00.000Z',
  createdAt: '2026-12-01T10:00:00.000Z',
  updatedAt: '2026-12-01T10:00:00.000Z',
};

const HIT: KnowledgeSearchHit = {
  chunkId: 'c-1',
  documentId: 'doc-9',
  filename: 'https://example.com/pricing',
  sourceUrl: 'https://example.com/pricing',
  content: 'Plans start at $10.',
  score: 0.8,
};

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });

describe('knowledge document types', () => {
  let hub: acruxcore;
  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn());
    hub = new acruxcore({ apiKey: 'test-key', baseUrl: 'http://localhost:3000/api/v1', maxRetries: 0, retryInterval: 1 });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('a crawled page is `needs_content` with its source URL, and a hit names the page', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(json({ data: [PAGE] })).mockResolvedValueOnce(json({ data: [HIT], dropped: [], stages: {} }));
    const [doc] = await hub.knowledgeBases.listDocuments('kb-1');
    const settled = (d: KnowledgeDocument): boolean => {
      switch (d.status) {
        case 'pending':
        case 'processing':
          return false;
        case 'ready':
        case 'failed':
        case 'needs_content':
          return true;
      }
    };
    expect(settled(doc!)).toBe(true);
    expect([doc!.source, doc!.sourceUrl, doc!.fetchedAt]).toEqual(['sitemap', 'https://example.com/pricing', '2026-12-01T10:00:00.000Z']);
    const [hit] = await hub.knowledgeBases.search('kb-1', 'price');
    expect(hit!.sourceUrl).toBe('https://example.com/pricing');
  });
});
