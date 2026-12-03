import { postProviderJson } from '../providers/post-provider-json';
import { ProviderError } from '../providers/adapter';
import type { ProviderCredentials } from '../providers/types';
import type { RerankAdapter, RerankHit, RerankRequest, RerankResponse } from './rerank-adapter';

/** Jina's API root, used when the connection sets no `base_url`. */
export const JINA_DEFAULT_BASE_URL = 'https://api.jina.ai/v1';

interface JinaRerankBody {
  model?: string;
  usage?: { total_tokens?: number };
  results?: Array<{ index?: unknown; relevance_score?: unknown }>;
}

/**
 * Jina's reason from an error body, which reads `{"detail": "...", "request_id": ..., "errors": [...]}`:
 * the `detail` string, or the body as it came when it is not that shape.
 */
function jinaReason(body: string): string {
  try {
    const detail = (JSON.parse(body) as { detail?: unknown }).detail;
    if (typeof detail === 'string' && detail.trim()) return detail.trim();
  } catch {
    // Not JSON: keep the text.
  }
  return body;
}

/** A malformed answer: not retriable, since the same call would get the same body. */
function badResponse(why: string): ProviderError {
  return new ProviderError(`Jina returned ${why}`, 502, 'BAD_RESPONSE', false);
}

/**
 * Jina's `POST /rerank` with the team's key. A connection's own `base_url` goes through the
 * SSRF-pinned path, like an OpenAI-compatible connection's; the default host does not.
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
      if (!(err instanceof ProviderError) || !err.detail) throw err;
      throw new ProviderError(err.message, err.status, err.providerCode, err.retriable, jinaReason(err.detail), err.retryAfter);
    }

    if (!data || !Array.isArray(data.results)) throw badResponse('no results list');
    const results: RerankHit[] = [];
    for (const r of data.results) {
      if (
        typeof r.index !== 'number' ||
        !Number.isInteger(r.index) ||
        r.index < 0 ||
        r.index >= req.documents.length ||
        typeof r.relevance_score !== 'number'
      ) {
        throw badResponse('a malformed result');
      }
      results.push({ index: r.index, score: r.relevance_score });
    }
    return { model: data.model ?? req.model, results, tokens: data.usage?.total_tokens ?? 0 };
  },
};
