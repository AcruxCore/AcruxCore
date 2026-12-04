import { postProviderJson } from '../providers/post-provider-json';
import type { ProviderCredentials } from '../providers/types';
import type { RerankAdapter, RerankRequest, RerankResponse } from './rerank-adapter';
import { billedCount, parseRerankResults, rethrowWithReason } from './rerank-wire';

/** Jina's API root, used when the connection sets no `base_url`. */
export const JINA_DEFAULT_BASE_URL = 'https://api.jina.ai/v1';

interface JinaRerankBody {
  model?: string;
  usage?: { total_tokens?: unknown };
  results?: unknown;
}

/**
 * Jina's `POST /rerank` with the team's key. A connection's own `base_url` goes through the
 * SSRF-pinned path, like an OpenAI-compatible connection's; the default host does not. Jina
 * bills per token and states no cost.
 */
export const jinaRerankAdapter: RerankAdapter = {
  provider: 'jina',

  async rerank(req: RerankRequest, creds: ProviderCredentials, signal?: AbortSignal): Promise<RerankResponse> {
    const base = (creds.baseUrl ?? JINA_DEFAULT_BASE_URL).replace(/\/+$/, '');
    let data: JinaRerankBody | null;
    try {
      data = (await postProviderJson(
        `${base}/rerank`,
        { Authorization: `Bearer ${creds.apiKey}` },
        { model: req.model, query: req.query, documents: req.documents, top_n: req.topN },
        creds.baseUrl !== undefined,
        'Jina',
        signal,
      )) as JinaRerankBody | null;
    } catch (err) {
      rethrowWithReason(err);
    }
    const results = parseRerankResults(data?.results, req.documents.length, 'Jina');
    return {
      model: data?.model ?? req.model,
      results,
      tokens: billedCount(data?.usage?.total_tokens),
      searchUnits: 0,
      reportedCostUsd: null,
    };
  },
};
