import type { Span } from '@/api/types';

const count = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) ? value : null);

/**
 * The one-line summary of a search stage on its span-tree row, read from the attributes the
 * API writes on `rerank` and `decision` spans: `top 4 of 20` (the reranker's top 4 of 20 candidates), or
 * `kept 1 of 3`. The threshold is in the span's attributes; the row stays short so it fits
 * beside an indented span name.
 *
 * A failed stage never fails the search, so its row says what the search did instead: a
 * failed rerank kept the vector-search order, a failed decision kept every passage.
 *
 * @param span - Any span; only `rerank` and `decision` spans get a summary.
 * @returns The summary, or null for another kind or a span without the counts.
 */
export function stageSummary(span: Pick<Span, 'kind' | 'status' | 'attributes'>): string | null {
  const a = span.attributes ?? {};
  if (span.kind === 'rerank') {
    if (span.status === 'error') return 'failed · kept search order';
    const candidates = count(a.candidates);
    const kept = count(a.kept);
    if (candidates === null || kept === null) return null;
    return `top ${kept} of ${candidates}`;
  }
  if (span.kind === 'decision') {
    if (span.status === 'error') return 'failed · kept every passage';
    const kept = count(a.kept);
    const dropped = count(a.dropped);
    if (kept === null || dropped === null) return null;
    return `kept ${kept} of ${kept + dropped}`;
  }
  return null;
}
