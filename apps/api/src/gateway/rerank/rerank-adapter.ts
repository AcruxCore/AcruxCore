import type { ProviderKind } from '../connections/connections.types';
import type { ProviderCredentials } from '../providers/types';

/** One rerank call as the gateway sends it, whatever the provider. */
export interface RerankRequest {
  /** The provider's model id (the gateway model's `upstreamModel`). */
  model: string;
  query: string;
  /** Candidate passages; non-empty. */
  documents: string[];
  /** How many to return, best first. */
  topN: number;
}

/** One reranked document: its position in the input list and the provider's relevance score. */
export interface RerankHit {
  index: number;
  /** Relevance score; may be negative, only the order and relative size mean anything. */
  score: number;
}

/** What a provider answered for one {@link RerankRequest}. */
export interface RerankResponse {
  /** The model id the provider says it ran. */
  model: string;
  /** Best first, at most `topN` entries. */
  results: RerankHit[];
  /** Tokens the provider billed for the call; 0 when it bills per search instead. */
  tokens: number;
  /**
   * Searches the provider billed (Cohere's `search_units`: one query with up to 100
   * documents); 0 when it bills per token.
   */
  searchUnits: number;
  /** The call's cost in USD as the provider stated it (OpenRouter's `usage.cost`), or null. */
  reportedCostUsd: number | null;
}

/**
 * A rerank provider: maps a {@link RerankRequest} to its wire format and its answer back.
 * One file per provider (`jina.rerank-adapter.ts`, `cohere.rerank-adapter.ts`,
 * `openai-compatible.rerank-adapter.ts`), registered in `rerank-adapters.ts`.
 */
export interface RerankAdapter {
  readonly provider: ProviderKind;
  /**
   * @param req - Model, query, documents and how many to keep.
   * @param creds - The connection's decrypted key and optional base URL.
   * @param signal - Optional extra deadline, combined with the gateway's own timeout.
   * @returns Indices into `req.documents` with scores, best first, and billed tokens.
   * @throws {ProviderError} On a non-2xx answer, a timeout, a network failure, a blocked
   *   base URL, or a body that is not a usable result list.
   */
  rerank(req: RerankRequest, creds: ProviderCredentials, signal?: AbortSignal): Promise<RerankResponse>;
}
