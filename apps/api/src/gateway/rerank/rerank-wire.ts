import { ProviderError } from '../providers/adapter';
import type { RerankHit } from './rerank-adapter';

/**
 * The request and answer shape Jina, Cohere (v2) and OpenRouter share: the request sends
 * `{ model, query, documents, top_n }`, and the answer lists `results` of
 * `{ index, relevance_score }`, best first. They differ only in where they report billing.
 */

/** A malformed answer: not retriable, since the same call would get the same body. */
function badResponse(label: string, why: string): ProviderError {
  return new ProviderError(`${label} returned ${why}`, 502, 'BAD_RESPONSE', false);
}

/**
 * Reads a rerank answer's `results` list.
 *
 * @param results - The answer's `results` field, unchecked.
 * @param documentCount - How many documents were sent; every index must point at one of them.
 * @param label - Provider name for the error message, e.g. `'Cohere'`.
 * @returns The hits in the order the provider gave them (best first).
 * @throws {ProviderError} 502 `BAD_RESPONSE` when `results` is not a list, or an entry has no
 *   integer index inside the sent documents or no numeric score.
 */
export function parseRerankResults(results: unknown, documentCount: number, label: string): RerankHit[] {
  if (!Array.isArray(results)) throw badResponse(label, 'no results list');
  return results.map((r: { index?: unknown; relevance_score?: unknown } | null) => {
    const index = r?.index;
    const score = r?.relevance_score;
    if (typeof index !== 'number' || !Number.isInteger(index) || index < 0 || index >= documentCount || typeof score !== 'number') {
      throw badResponse(label, 'a malformed result');
    }
    return { index, score };
  });
}

/**
 * The provider's own reason from an error body: Jina's `{"detail": "..."}`, Cohere's
 * `{"message": "..."}` or OpenRouter's `{"error": {"message": "..."}}`. Anything else (a body
 * that is not JSON, or JSON of another shape) comes back as it was.
 *
 * @param body - The error body as text, as `ProviderError.detail` holds it.
 * @returns The reason, trimmed, or `body` unchanged.
 */
export function rerankErrorReason(body: string): string {
  try {
    const parsed = JSON.parse(body) as { detail?: unknown; message?: unknown; error?: { message?: unknown } };
    for (const candidate of [parsed.detail, parsed.message, parsed.error?.message]) {
      if (typeof candidate === 'string' && candidate.trim()) return candidate.trim();
    }
  } catch {
    // Not JSON: keep the text.
  }
  return body;
}

/**
 * Re-throws a failed provider call with its detail cut down to the provider's own reason.
 *
 * @param err - What the call threw.
 * @returns Never.
 * @throws {ProviderError} The same error with `detail` replaced by {@link rerankErrorReason};
 *   any other error unchanged.
 */
export function rethrowWithReason(err: unknown): never {
  if (!(err instanceof ProviderError) || !err.detail) throw err;
  throw new ProviderError(err.message, err.status, err.providerCode, err.retriable, rerankErrorReason(err.detail), err.retryAfter);
}

/**
 * A non-negative finite number from an answer's billing field, or 0.
 *
 * @param value - The field, unchecked.
 * @returns `value` when it is a non-negative finite number, else 0.
 */
export function billedCount(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0;
}
