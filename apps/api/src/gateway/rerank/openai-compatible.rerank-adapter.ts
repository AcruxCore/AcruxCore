import { ProviderError } from '../providers/adapter';
import { postProviderJson } from '../providers/post-provider-json';
import type { ProviderCredentials } from '../providers/types';
import type { RerankAdapter, RerankRequest, RerankResponse } from './rerank-adapter';
import { billedCount, parseRerankResults, rethrowWithReason } from './rerank-wire';

interface RouterRerankBody {
  model?: unknown;
  results?: unknown;
  usage?: { total_tokens?: unknown; search_units?: unknown; cost?: unknown };
}

/**
 * `POST {base_url}/rerank` on an OpenAI-compatible connection, with the connection's key and
 * its own extra headers. OpenRouter serves this endpoint for its rerank models
 * (`cohere/rerank-v3.5`, `qwen/qwen3-reranker-8b`, …); a host without it answers with an
 * error, which a model's Test shows. Keyed on the provider kind, not on the host, as the
 * decider is (phase-6 FAQ Q8, Q9). The answer states its cost in `usage.cost`, and bills
 * either `total_tokens` or `search_units` depending on the model.
 */
export const openAiCompatibleRerankAdapter: RerankAdapter = {
  provider: 'openai_compatible',

  async rerank(req: RerankRequest, creds: ProviderCredentials, signal?: AbortSignal): Promise<RerankResponse> {
    if (!creds.baseUrl) {
      throw new ProviderError('openai_compatible connection is missing base_url', 502, 'MISSING_BASE_URL', false);
    }
    let data: RouterRerankBody | null;
    try {
      data = (await postProviderJson(
        `${creds.baseUrl.replace(/\/+$/, '')}/rerank`,
        { ...(creds.headers ?? {}), Authorization: `Bearer ${creds.apiKey}` },
        { model: req.model, query: req.query, documents: req.documents, top_n: req.topN },
        true,
        'OpenAI-compatible provider',
        signal,
      )) as RouterRerankBody | null;
    } catch (err) {
      rethrowWithReason(err);
    }
    const results = parseRerankResults(data?.results, req.documents.length, 'OpenAI-compatible provider');
    const cost = data?.usage?.cost;
    return {
      model: typeof data?.model === 'string' && data.model ? data.model : req.model,
      results,
      tokens: billedCount(data?.usage?.total_tokens),
      searchUnits: billedCount(data?.usage?.search_units),
      reportedCostUsd: typeof cost === 'number' && Number.isFinite(cost) && cost >= 0 ? cost : null,
    };
  },
};
