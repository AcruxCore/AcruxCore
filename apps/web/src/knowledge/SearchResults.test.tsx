// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { KbSearchHit } from '@/api';
import { SearchResults } from './SearchResults';

const hit = (over: Partial<KbSearchHit>): KbSearchHit => ({
  chunkId: 'c1', documentId: 'd1', filename: 'refunds.md', content: 'Refunds take 5 days.', score: 0.8123, ...over,
});

afterEach(cleanup);

describe('SearchResults', () => {
  it('shows the vector score, rerank score and decision for each kept hit', () => {
    render(<SearchResults result={{ data: [hit({ rerankScore: 0.9312, decision: 0.88 })], dropped: [], stages: { rerank: { ok: true }, decide: { ok: true } } }} />);
    const kept = screen.getByTestId('kb-search-results');
    expect(within(kept).getByText('Refunds take 5 days.')).toBeTruthy();
    expect(within(kept).getByText('0.812')).toBeTruthy();
    expect(within(kept).getByText('0.931')).toBeTruthy();
    expect(within(kept).getByText('88%')).toBeTruthy();
    expect(screen.queryByText('Dropped by the decision model')).toBeNull();
  });

  it('lists dropped hits apart, under their own heading', () => {
    render(
      <SearchResults
        result={{
          data: [hit({ decision: 0.9 })],
          dropped: [hit({ chunkId: 'c2', content: 'Our office dog is called Biscuit.', decision: 0.04 })],
          stages: { decide: { ok: true } },
        }}
      />,
    );
    const dropped = screen.getByTestId('kb-search-dropped');
    expect(within(dropped).getByText('Dropped by the decision model')).toBeTruthy();
    expect(within(dropped).getByText('Our office dog is called Biscuit.')).toBeTruthy();
    expect(within(dropped).getByText('4%')).toBeTruthy();
    expect(within(screen.getByTestId('kb-search-results')).queryByText('Our office dog is called Biscuit.')).toBeNull();
  });

  it('turns a failed stage into a one-line warning', () => {
    render(<SearchResults result={{ data: [hit({})], dropped: [], stages: { rerank: { ok: false, error: 'Jina returned 502' } } }} />);
    expect(screen.getByRole('status').textContent).toBe('Reranking failed, so results keep their vector order: Jina returned 502');
  });

  it('says when nothing was found', () => {
    render(<SearchResults result={{ data: [], dropped: [], stages: {} }} />);
    expect(screen.getByText('No chunks found.')).toBeTruthy();
  });
});
