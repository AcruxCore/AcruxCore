import { guardedFetch } from '../providers/guarded-fetch';
import { listsPerTokenPrices } from '../providers/list-models';
import { ProviderError } from '../providers/adapter';
import type { ProviderCredentials } from '../providers/types';
import type { ProviderKind } from './connections.types';

/** Headers deadline for the key probe, shorter than a completion's. */
const PROBE_TIMEOUT_MS = 10_000;

/**
 * How a saved key is proven to work.
 * - `key-endpoint`: OpenRouter's own host. Its model list answers 200 with no key at all,
 *   so only `GET <base>/key` says whether the key exists.
 * - `list`: OpenAI, Anthropic, Gemini and Runware on their own hosts, whose model list
 *   refuses a missing or bad key.
 * - `completion`: everything else (any custom host, the rerank-only providers). Such a host's
 *   model list may be public, so one call on a registered chat model is the proof; the list
 *   is never trusted there, so with no chat model registered the key stays unverified.
 */
export type KeyCheckKind = 'key-endpoint' | 'list' | 'completion';

/**
 * Picks how to prove a key for this connection.
 *
 * @param provider - The connection's provider kind.
 * @param baseUrl - `config.base_url`, when set.
 * @returns The proof to use. A custom base URL always rules out `list`: the host behind it is unknown.
 */
export function keyCheckKind(provider: ProviderKind, baseUrl: string | undefined): KeyCheckKind {
  if (baseUrl && (provider === 'openai_compatible' || provider === 'openai') && listsPerTokenPrices(baseUrl)) {
    return 'key-endpoint';
  }
  if (baseUrl === undefined && (provider === 'openai' || provider === 'anthropic' || provider === 'gemini')) return 'list';
  if (provider === 'runware') return 'list';
  return 'completion';
}

/**
 * Asks OpenRouter whether a key exists: `GET <base>/key` answers 200 for a real key and 401
 * for any other, unlike its public model list.
 *
 * @param baseUrl - The connection's base URL (OpenRouter's, e.g. `https://openrouter.ai/api/v1`).
 * @param creds - The decrypted key and the connection's headers.
 * @throws {ProviderError} When the answer is not 2xx (its status and message are kept).
 * @throws {DOMException} `TimeoutError` when no response headers arrive within 10 s.
 */
export async function probeKeyEndpoint(baseUrl: string, creds: ProviderCredentials): Promise<void> {
  const { res, dispatcher } = await guardedFetch(
    `${baseUrl.replace(/\/+$/, '')}/key`,
    { method: 'GET', headers: { Accept: 'application/json', ...(creds.headers ?? {}), Authorization: `Bearer ${creds.apiKey}` } },
    true,
    'OpenAI-compatible provider',
    PROBE_TIMEOUT_MS,
    true,
  );
  try {
    const text = await res.text();
    if (!res.ok) {
      throw new ProviderError(`The provider refused the key (HTTP ${res.status}): ${text.slice(0, 200)}`, res.status, 'PROVIDER_ERROR', false);
    }
  } finally {
    await dispatcher?.close();
  }
}
