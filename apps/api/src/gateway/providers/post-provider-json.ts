import type { Agent } from 'undici';
import { ProviderError, GATEWAY_TIMEOUT_MS, summarizeProviderDetail, parseRetryAfter, OWN_TIMEOUT_CODE } from './adapter';
import { providerCallSignal } from './timeout';
import { guardedFetch } from './guarded-fetch';

/**
 * One buffered JSON POST to a provider, with the same SSRF guard, deadline and error
 * mapping every adapter's `chatCompletion` uses. Written for the embeddings calls, which
 * need nothing else from a provider than "send this body, give me the JSON".
 *
 * @param url - Absolute endpoint URL.
 * @param headers - Request headers (auth included); `Content-Type` is added.
 * @param body - JSON-serializable request body.
 * @param usesCustomBaseUrl - True when `url` came from the team's own base URL (SSRF-pinned).
 * @param label - Provider name used in error messages, e.g. `'OpenAI'`.
 * @param deadline - Optional extra abort signal, combined with the gateway's own timeout.
 * @returns The parsed JSON response body.
 * @throws {ProviderError} A non-2xx (retriable on 429/5xx, the provider's own reason in
 *   `detail`), a timeout (504) while waiting for headers or reading the body, a network
 *   failure (502), or a 2xx body that is not JSON (502 `BAD_RESPONSE`).
 */
export async function postProviderJson(
  url: string,
  headers: Record<string, string>,
  body: unknown,
  usesCustomBaseUrl: boolean,
  label: string,
  deadline?: AbortSignal,
): Promise<unknown> {
  let res: Response;
  let dispatcher: Agent | undefined;
  try {
    ({ res, dispatcher } = await guardedFetch(
      url,
      {
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: providerCallSignal(deadline),
      },
      usesCustomBaseUrl,
      label,
      GATEWAY_TIMEOUT_MS,
      true,
    ));
  } catch (err) {
    if (err instanceof ProviderError) throw err;
    const isTimeout = err instanceof Error && err.name === 'TimeoutError';
    throw new ProviderError(
      isTimeout ? `${label} request timed out` : `${label} network error: ${(err as Error).message}`,
      isTimeout ? 504 : 502,
      isTimeout ? OWN_TIMEOUT_CODE : 'network_error',
      true,
    );
  }
  try {
    if (!res.ok) {
      const detail = await res.text().catch(() => '');
      throw new ProviderError(
        `${label} request failed with status ${res.status}`,
        res.status,
        undefined,
        res.status === 429 || res.status >= 500,
        summarizeProviderDetail(detail),
        parseRetryAfter(res.headers),
      );
    }
    const text = await readBody(res, label);
    try {
      return JSON.parse(text) as unknown;
    } catch {
      // A 200 with an HTML page: a proxy, a captive portal, or a base_url pointing at a website.
      throw new ProviderError(`${label} returned a response that is not JSON`, 502, 'BAD_RESPONSE', false);
    }
  } finally {
    if (dispatcher) await dispatcher.close();
  }
}

/**
 * Reads a 2xx body as text, mapping a failure mid-read the way a failure before the headers
 * is mapped. The deadline keeps running while the body arrives, so a provider that sends its
 * headers and then stalls aborts here, and without this the caller got a raw `TimeoutError`.
 *
 * @param res - A 2xx response whose body has not been read.
 * @param label - Provider name used in error messages.
 * @returns The whole body.
 * @throws {ProviderError} 504 (`OWN_TIMEOUT_CODE`) when the deadline passes mid-read, 502 on
 *   any other read failure; both retriable.
 */
async function readBody(res: Response, label: string): Promise<string> {
  try {
    return await res.text();
  } catch (err) {
    if (err instanceof ProviderError) throw err;
    // By name, not `instanceof Error`: the abort reason is a DOMException, which is not an
    // instance of the Error of every realm (Jest's VM context, for one).
    const isTimeout = (err as { name?: unknown } | null)?.name === 'TimeoutError';
    throw new ProviderError(
      isTimeout ? `${label} request timed out` : `${label} network error: ${(err as Error).message}`,
      isTimeout ? 504 : 502,
      isTimeout ? OWN_TIMEOUT_CODE : 'network_error',
      true,
    );
  }
}
