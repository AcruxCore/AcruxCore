import { postProviderJson } from '../providers/post-provider-json';
import type { ProviderCredentials } from '../providers/types';
import type { RerankAdapter, RerankRequest, RerankResponse } from './rerank-adapter';
import { billedCount, parseRerankResults, rethrowWithReason } from './rerank-wire';

/** Cohere's v2 API root, used when the connection sets no `base_url`. */
export const COHERE_DEFAULT_BASE_URL = 'https://api.cohere.com/v2';

interface CohereRerankBody {
  results?: unknown;
  meta?: { billed_units?: { search_units?: unknown; input_tokens?: unknown } };
}

/**
 * Cohere's `POST /v2/rerank` with the team's key. The answer names no model and states no
 * cost; `meta.billed_units` says what Cohere billed: `search_units` for rerank-v3.5 and
 * rerank-v4.0 (one query with up to 100 documents), `input_tokens` for rerank-v5.0. The
 * gateway model's own prices turn either into a cost (see `rerank-cost.ts`).
 */
export const cohereRerankAdapter: RerankAdapter = {
  provider: 'cohere',

  async rerank(req: RerankRequest, creds: ProviderCredentials, signal?: AbortSignal): Promise<RerankResponse> {
    const base = (creds.baseUrl ?? COHERE_DEFAULT_BASE_URL).replace(/\/+$/, '');
    let data: CohereRerankBody | null;
    try {
      data = (await postProviderJson(
        `${base}/rerank`,
        { Authorization: `Bearer ${creds.apiKey}` },
        { model: req.model, query: req.query, documents: req.documents, top_n: req.topN },
        creds.baseUrl !== undefined,
        'Cohere',
        signal,
      )) as CohereRerankBody | null;
    } catch (err) {
      rethrowWithReason(err);
    }
    const results = parseRerankResults(data?.results, req.documents.length, 'Cohere');
    const billed = data?.meta?.billed_units;
    return {
      model: req.model,
      results,
      tokens: billedCount(billed?.input_tokens),
      searchUnits: billedCount(billed?.search_units),
      reportedCostUsd: null,
    };
  },
};
