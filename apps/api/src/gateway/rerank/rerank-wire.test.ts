import { ProviderError } from '../providers/adapter';
import { parseRerankResults, rerankErrorReason } from './rerank-wire';

describe('rerankErrorReason', () => {
  // The bodies below are copied from real answers (2026-12-04).
  it("reads Jina's detail, Cohere's message and OpenRouter's error.message", () => {
    expect(rerankErrorReason('{"detail":"rerank backend down"}')).toBe('rerank backend down');
    expect(
      rerankErrorReason(
        `{"id":"d0770ce8-a841-4181-b810-1c5ef83f7916","message":"model 'rerank-4-pro' not found, make sure the correct model ID was used and that you have access to the model."}`,
      ),
    ).toBe("model 'rerank-4-pro' not found, make sure the correct model ID was used and that you have access to the model.");
    expect(rerankErrorReason('{"error":{"message":"Model jina-ai/jina-reranker-v3 does not exist","code":400}}')).toBe(
      'Model jina-ai/jina-reranker-v3 does not exist',
    );
  });

  it('keeps a body that is not one of those shapes', () => {
    expect(rerankErrorReason('<html>bad gateway</html>')).toBe('<html>bad gateway</html>');
    expect(rerankErrorReason('{"ok":false}')).toBe('{"ok":false}');
  });
});

describe('parseRerankResults', () => {
  it('keeps the order and refuses an index outside the sent documents', () => {
    expect(parseRerankResults([{ index: 1, relevance_score: 0.9 }, { index: 0, relevance_score: 0.1 }], 2, 'Cohere')).toEqual([
      { index: 1, score: 0.9 },
      { index: 0, score: 0.1 },
    ]);
    expect(() => parseRerankResults([{ index: 2, relevance_score: 0.9 }], 2, 'Cohere')).toThrow(ProviderError);
    expect(() => parseRerankResults(undefined, 2, 'Cohere')).toThrow('Cohere returned no results list');
  });
});
