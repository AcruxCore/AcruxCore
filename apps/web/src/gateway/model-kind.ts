import type { GatewayModelKind, ProviderKind } from '@/api';

/** The Kind select's options, in order, with the names the dashboard shows for each kind. */
export const MODEL_KIND_OPTIONS: ReadonlyArray<{ value: GatewayModelKind; label: string }> = [
  { value: 'chat', label: 'Chat' },
  { value: 'embedding', label: 'Embedding' },
  { value: 'decision', label: 'Decision' },
  { value: 'rerank', label: 'Rerank' },
];

/** Providers whose connections serve rerank models, and nothing else. Mirrors the API's rule. */
const RERANK_PROVIDERS: ReadonlySet<string> = new Set<ProviderKind>(['jina']);

/**
 * The dashboard name of a kind.
 *
 * @param kind - A model kind.
 * @returns Its label in the Kind select, e.g. "Embedding"; the raw value for a kind this
 *   dashboard does not know yet.
 */
export function modelKindLabel(kind: GatewayModelKind): string {
  return MODEL_KIND_OPTIONS.find((o) => o.value === kind)?.label ?? kind;
}

/**
 * The kinds a model on a connection of this provider may have: a Jina connection serves only
 * rerank models, and every other provider serves every kind but rerank. The API refuses any
 * other pairing with `MODEL_KIND_MISMATCH`.
 *
 * @param provider - The connection's provider; undefined before one is picked.
 * @returns The Kind select's options for it, in order.
 */
export function kindOptionsFor(provider: ProviderKind | undefined): ReadonlyArray<{ value: GatewayModelKind; label: string }> {
  const rerankOnly = provider !== undefined && RERANK_PROVIDERS.has(provider);
  return MODEL_KIND_OPTIONS.filter((o) => (o.value === 'rerank') === rerankOnly);
}

/**
 * The hint an empty model picker shows: which kind it needs and where to register one. A
 * rerank model also needs the team's own Jina key first, so its hint starts there.
 *
 * @param kind - The kind the picker lists.
 * @returns One sentence, e.g. "Register an embedding model in Gateway → Models, with its kind set to Embedding."
 */
export function noModelsOfKindHint(kind: GatewayModelKind): string {
  if (kind === 'rerank') {
    return 'Add a Jina connection in Gateway → Connections, then register a rerank model on it in Gateway → Models.';
  }
  const word = modelKindLabel(kind).toLowerCase();
  const article = /^[aeiou]/.test(word) ? 'an' : 'a';
  return `Register ${article} ${word} model in Gateway → Models, with its kind set to ${modelKindLabel(kind)}.`;
}
