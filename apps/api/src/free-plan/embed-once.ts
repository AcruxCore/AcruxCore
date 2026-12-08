import type { ProviderConnection } from '@prisma/client';
import { connectionHeaders } from '../gateway/connections/connection-headers';
import { resolveConnectionSecret } from '../gateway/connections/connection-secret';
import { getAdapter, ProviderError } from '../gateway/providers/adapter';

/** Longest one test embedding may take before it counts as failed. */
export const EMBED_ONCE_TIMEOUT_MS = 20_000;

/**
 * Embeds one short text through a connection with a model id the user typed, with no gateway
 * model made for it. The move card's "Test" button and the move itself use it to prove an
 * embedding model works, and to learn its vector size, before any base is re-indexed on it.
 *
 * @param conn - The team's own connection, with its stored secret and config.
 * @param upstreamModel - The provider's embedding model id, as typed.
 * @returns `{ ok: true, dimensions }`, or `{ ok: false, error }` with the provider's reason. Never
 *   throws: a provider without an embeddings API, an empty vector, a timeout and a key that no
 *   longer decrypts are all `ok: false`.
 */
export async function embedOnce(
  conn: ProviderConnection,
  upstreamModel: string,
): Promise<{ ok: true; dimensions: number } | { ok: false; error: string }> {
  const adapter = getAdapter(conn.provider);
  if (!adapter.embed) return { ok: false, error: `${conn.provider} has no embeddings API.` };
  try {
    const config = (conn.config ?? {}) as Record<string, unknown>;
    const out = await adapter.embed(
      { model: upstreamModel, input: ['probe'] },
      {
        apiKey: resolveConnectionSecret(conn),
        baseUrl: typeof config['base_url'] === 'string' ? (config['base_url'] as string) : undefined,
        headers: connectionHeaders(conn.config, conn.id),
      },
      AbortSignal.timeout(EMBED_ONCE_TIMEOUT_MS),
    );
    const dimensions = out.vectors[0]?.length ?? 0;
    if (dimensions < 1) return { ok: false, error: 'The provider returned an empty vector.' };
    return { ok: true, dimensions };
  } catch (err) {
    return { ok: false, error: err instanceof ProviderError || err instanceof Error ? err.message : String(err) };
  }
}
