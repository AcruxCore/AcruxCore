import type { ProviderKind } from '../connections/connections.types';
import type { RerankAdapter } from './rerank-adapter';
import { jinaRerankAdapter } from './jina.rerank-adapter';
import { cohereRerankAdapter } from './cohere.rerank-adapter';
import { openAiCompatibleRerankAdapter } from './openai-compatible.rerank-adapter';

/** Every provider that can serve a rerank model, with its adapter. A new provider is one more file and one more entry. */
const REGISTRY: Partial<Record<ProviderKind, RerankAdapter>> = {
  jina: jinaRerankAdapter,
  cohere: cohereRerankAdapter,
  openai_compatible: openAiCompatibleRerankAdapter,
};

/** Providers whose connections serve rerank models and nothing else. */
const RERANK_ONLY: ReadonlySet<ProviderKind> = new Set<ProviderKind>(['jina', 'cohere']);

/**
 * @param provider - A connection's provider kind.
 * @returns The rerank adapter for it, or null when the provider cannot rerank.
 */
export function getRerankAdapter(provider: ProviderKind): RerankAdapter | null {
  return REGISTRY[provider] ?? null;
}

/**
 * Whether a connection of this provider can serve a rerank model.
 *
 * @param provider - A connection's provider kind.
 * @returns True for `jina`, `cohere` and `openai_compatible` (OpenRouter's `/rerank`).
 */
export function canRerank(provider: ProviderKind): boolean {
  return getRerankAdapter(provider) !== null;
}

/**
 * Whether a connection of this provider serves rerank models only: a model on it must be of
 * kind `rerank`. An `openai_compatible` connection can rerank but serves every other kind too.
 *
 * @param provider - A connection's provider kind.
 * @returns True for `jina` and `cohere`.
 */
export function isRerankOnlyProvider(provider: ProviderKind): boolean {
  return RERANK_ONLY.has(provider);
}
