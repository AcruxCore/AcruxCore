import type { ProviderConnection } from '@prisma/client';
import { connectionHeaders } from '../gateway/connections/connection-headers';
import { resolveConnectionSecret } from '../gateway/connections/connection-secret';
import { getAdapter, ProviderError } from '../gateway/providers/adapter';

/** Longest one test chat message may take before it counts as failed. */
export const CHAT_ONCE_TIMEOUT_MS = 30_000;

/**
 * Sends one short chat message through a connection with a model id the user picked or typed,
 * with no gateway model made for it. The move card's "Test" button beside the chat model uses it
 * to show whether that model answers on the key before any assistant moves.
 *
 * @param conn - The team's own connection, with its stored secret and config.
 * @param upstreamModel - The provider's chat model id.
 * @returns `{ ok: true, latencyMs }`, or `{ ok: false, error }` with the provider's reason. Never
 *   throws: a refused model, a timeout and a key that no longer decrypts are all `ok: false`.
 */
export async function chatOnce(
  conn: ProviderConnection,
  upstreamModel: string,
): Promise<{ ok: true; latencyMs: number } | { ok: false; error: string }> {
  const startedAt = Date.now();
  try {
    const config = (conn.config ?? {}) as Record<string, unknown>;
    await getAdapter(conn.provider).chatCompletion(
      { model: upstreamModel, messages: [{ role: 'user', content: 'ping' }] },
      {
        apiKey: resolveConnectionSecret(conn),
        baseUrl: typeof config['base_url'] === 'string' ? (config['base_url'] as string) : undefined,
        headers: connectionHeaders(conn.config, conn.id),
      },
      AbortSignal.timeout(CHAT_ONCE_TIMEOUT_MS),
    );
    return { ok: true, latencyMs: Date.now() - startedAt };
  } catch (err) {
    return { ok: false, error: err instanceof ProviderError || err instanceof Error ? err.message : String(err) };
  }
}
