import { ProviderError } from '../providers/adapter';
import { startFakeProvider, type FakeProvider } from '../../test-utils/fake-provider';
import { jinaRerankAdapter } from './jina.rerank-adapter';

let fake: FakeProvider;

beforeAll(async () => {
  fake = await startFakeProvider();
});
beforeEach(() => fake.reset());
afterAll(async () => {
  await fake.close();
});

describe('jinaRerankAdapter', () => {
  it("returns indices best first and sends the model, top_n and the connection's key to its base URL", async () => {
    const docs = ['bananas are yellow', 'the capital of France is Paris', 'Paris hosts the Louvre museum in France'];
    const out = await jinaRerankAdapter.rerank(
      { model: 'jina-reranker-v3', query: 'capital of France Paris', documents: docs, topN: 2 },
      { apiKey: 'jina-team-key', baseUrl: `${fake.baseUrl}/` },
    );

    expect(out.results.map((r) => r.index)).toEqual([1, 2]);
    expect(out.results[0]!.score).toBeGreaterThan(out.results[1]!.score);
    expect(out).toMatchObject({ model: 'jina-reranker-v3', tokens: 3 });
    expect(fake.rerankRequests).toHaveLength(1);
    expect(fake.rerankRequests[0]).toMatchObject({ top_n: 2, auth: 'Bearer jina-team-key', query: 'capital of France Paris', model: 'jina-reranker-v3' });
    expect(fake.rerankRequests[0]!.documents).toEqual(docs);
  });

  it("throws a ProviderError whose detail is Jina's own reason, not its whole JSON body", async () => {
    fake.onRerank(null); // answers 500 {"detail":"rerank backend down"}, Jina's error shape
    const err = await jinaRerankAdapter
      .rerank({ model: 'jina-reranker-v3', query: 'q', documents: ['a'], topN: 1 }, { apiKey: 'k', baseUrl: fake.baseUrl })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ProviderError);
    expect(err).toMatchObject({ status: 500, retriable: true });
    expect((err as ProviderError).detail).toBe('rerank backend down');
  });
});
