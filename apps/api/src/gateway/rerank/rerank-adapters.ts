import type { ProviderKind } from '../connections/connections.types';
import type { RerankAdapter } from './rerank-adapter';
import { jinaRerankAdapter } from './jina.rerank-adapter';

/** Every rerank provider's adapter. A new provider (Cohere) is one more file and one more entry. */
const REGISTRY: Partial<Record<ProviderKind, RerankAdapter>> = {
  jina: jinaRerankAdapter,
};

/**
 * @param provider - A connection's provider kind.
 * @returns The rerank adapter for it, or null when the provider cannot rerank.
 */
export function getRerankAdapter(provider: ProviderKind): RerankAdapter | null {
  return REGISTRY[provider] ?? null;
}

/**
 * Whether a connection of this provider serves rerank models. Such a provider serves nothing
 * else: a model on it must be of kind `rerank`, and a `rerank` model must be on one of them.
 *
 * @param provider - A connection's provider kind.
 * @returns True for `jina`.
 */
export function isRerankProvider(provider: ProviderKind): boolean {
  return getRerankAdapter(provider) !== null;
}
