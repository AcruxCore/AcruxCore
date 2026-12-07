import { describe, expect, it } from 'vitest';
import type { KnowledgeDocumentStatus } from '@/api';
import { acceptedFileTypes, canReprocess, chunkStrategyLabel, crawlSummaryLine, documentCountLine, formatCell, documentStatusView, formatBytes, hasSearchableDocuments, lastmodNote, partitionFiles } from './knowledge-format';

describe('formatBytes', () => {
  it('picks a unit', () => {
    expect(formatBytes(812)).toBe('812 B');
    expect(formatBytes(14540)).toBe('14.2 KB');
    expect(formatBytes(3.1 * 1024 * 1024)).toBe('3.1 MB');
  });
});

describe('documentStatusView', () => {
  it('labels every status', () => {
    expect(documentStatusView('pending').label).toBe('Queued');
    expect(documentStatusView('processing').label).toBe('Processing');
    expect(documentStatusView('ready')).toEqual({ label: 'Ready', tone: 'prod' });
    expect(documentStatusView('failed').tone).toBe('warn');
  });
});

describe('partitionFiles', () => {
  it('takes .txt, .md, .pdf and .docx into a documents base, refusing other types and oversize files', () => {
    const small = new File(['hi'], 'a.MD');
    const pdf = new File(['%PDF'], 'b.pdf');
    const doc = new File(['x'], 'c.docx');
    const csv = new File(['a,b'], 'e.csv');
    const big = new File([new Uint8Array(10 * 1024 * 1024 + 1)], 'd.txt');
    const { ok, rejected } = partitionFiles([small, pdf, doc, csv, big], 'documents');
    expect(ok.map((f) => f.name)).toEqual(['a.MD', 'b.pdf', 'c.docx']);
    expect(rejected).toEqual([
      { name: 'e.csv', reason: 'only .txt, .md, .pdf and .docx files' },
      { name: 'd.txt', reason: 'larger than 10 MB' },
    ]);
  });

  it('takes only .csv and .xlsx into a tables base', () => {
    const { ok, rejected } = partitionFiles([new File(['a'], 'o.csv'), new File(['a'], 'p.XLSX'), new File(['a'], 'n.md')], 'tables');
    expect(ok.map((f) => f.name)).toEqual(['o.csv', 'p.XLSX']);
    expect(rejected).toEqual([{ name: 'n.md', reason: 'only .csv and .xlsx files' }]);
  });
});

describe('acceptedFileTypes and chunkStrategyLabel', () => {
  it('match what the API takes and the dialog shows', () => {
    expect(acceptedFileTypes('documents')).toBe('.txt,.md,.pdf,.docx');
    expect(acceptedFileTypes('tables')).toBe('.csv,.xlsx');
    expect(chunkStrategyLabel('recursive')).toBe('Paragraphs and sentences');
    expect(chunkStrategyLabel('semantic')).toBe('By meaning');
    expect(chunkStrategyLabel(undefined)).toBe('Paragraphs and sentences');
  });
});

describe('hasSearchableDocuments', () => {
  it('is true once any document is ready, from the polled list rather than a stale base count', () => {
    expect(hasSearchableDocuments(undefined)).toBe(false);
    expect(hasSearchableDocuments([{ status: 'pending' }, { status: 'processing' }])).toBe(false);
    expect(hasSearchableDocuments([{ status: 'failed' }, { status: 'ready' }])).toBe(true);
  });
});

describe('formatCell', () => {
  it('shows null as empty, objects as JSON and the rest as text', () => {
    expect(formatCell(null)).toBe('');
    expect(formatCell(12)).toBe('12');
    expect(formatCell(false)).toBe('false');
    expect(formatCell('9007199254740993')).toBe('9007199254740993');
    expect(formatCell({ a: 1 })).toBe('{"a":1}');
  });
});

describe('website pages', () => {
  const old = new Date(Date.now() - 60 * 60_000).toISOString();

  it('shows a page the crawler could not read as needing text, never as retryable', () => {
    expect(documentStatusView('needs_content')).toEqual({ label: 'Needs text', tone: 'warn' });
    expect(canReprocess({ status: 'needs_content', updatedAt: old })).toBe(false);
  });

  it('offers no retry on a crawled page, which the next crawl fetches again', () => {
    expect(canReprocess({ status: 'failed', updatedAt: old, source: 'sitemap' })).toBe(false);
    expect(canReprocess({ status: 'failed', updatedAt: old, source: 'upload' })).toBe(true);
  });

  const summary = { listed: 120, withoutLastmod: 0, added: 3, updated: 2, unchanged: 110, skipped: 0, removed: 1, needsContent: 2, failed: 1 };

  it('sums up a crawl, leaving out zero counts', () => {
    expect(crawlSummaryLine(summary)).toBe('120 pages listed: 3 added, 2 updated, 110 unchanged, 1 removed, 2 need text, 1 failed');
    expect(crawlSummaryLine({ ...summary, needsContent: 1 })).toBe('120 pages listed: 3 added, 2 updated, 110 unchanged, 1 removed, 1 needs text, 1 failed');
    expect(crawlSummaryLine({ ...summary, added: 0, updated: 0, removed: 0, needsContent: 0, failed: 0, unchanged: 0, skipped: 120 })).toBe(
      '120 pages listed: 120 already in this knowledge base',
    );
  });

  it('says a skipped page is already in the base, not left out', () => {
    // The crawl a raised page limit starts: the first 200 pages were stored by the crawl before.
    expect(crawlSummaryLine({ ...summary, listed: 277, added: 77, updated: 0, unchanged: 0, skipped: 199, removed: 0, needsContent: 1, failed: 0 })).toBe(
      '277 pages listed: 77 added, 199 already in this knowledge base, 1 needs text',
    );
  });

  it('says when pages have no last-modified date, since only a whole-site crawl updates them', () => {
    expect(lastmodNote(summary)).toBeNull();
    expect(lastmodNote({ ...summary, withoutLastmod: 120 })).toBe(
      'None of the 120 listed pages has a last-modified date (<lastmod>) in the sitemap, so the scheduled refresh never updates them. Click Re-crawl whole site to update them.',
    );
    expect(lastmodNote({ ...summary, withoutLastmod: 7 })).toBe(
      '7 of the 120 listed pages have no last-modified date (<lastmod>) in the sitemap, so the scheduled refresh never updates them. Click Re-crawl whole site to update them.',
    );
    expect(lastmodNote({ ...summary, withoutLastmod: 1 })).toBe(
      '1 of the 120 listed pages has no last-modified date (<lastmod>) in the sitemap, so the scheduled refresh never updates it. Click Re-crawl whole site to update it.',
    );
  });
});

describe('documentCountLine', () => {
  const docs = (...statuses: KnowledgeDocumentStatus[]) => statuses.map((status) => ({ status }));

  it('counts every document and splits them by status, leaving out zero counts', () => {
    expect(documentCountLine(docs('ready', 'ready', 'pending', 'processing', 'needs_content', 'failed'))).toBe(
      '6 documents: 2 ready, 2 indexing, 1 needs text, 1 failed',
    );
    expect(documentCountLine(docs('ready', 'needs_content', 'needs_content'))).toBe('3 documents: 1 ready, 2 need text');
  });

  it('says so when every document is ready', () => {
    expect(documentCountLine(docs('ready'))).toBe('1 document, ready');
    expect(documentCountLine(docs('ready', 'ready'))).toBe('2 documents, all ready');
  });

  it('is null for an empty base, which shows its own empty state', () => {
    expect(documentCountLine([])).toBeNull();
  });
});
