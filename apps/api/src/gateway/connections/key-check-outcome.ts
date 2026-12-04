import { AppError } from '../../shared/errors';
import { ProviderError } from '../providers/adapter';
import type { ConnectionVerifyResult } from './connections.types';
import { redactSecret } from './redact-secret';

/** The note when the key test ran but learned nothing about the key. */
export const KEY_TEST_UNFINISHED = 'Could not finish the key test. The key will count after its first successful call.';

/**
 * Turns whatever stopped a key test into its outcome. Only a 401 or 403 says the provider refused
 * the key. Any other status (a 400 from a model that needs more than one output token, a 404, a
 * rate limit, an outage), a timeout or a network error says nothing about the key, so the test is
 * unfinished (`verified: false`, `error: null`, a note): the key counts after its first successful
 * call. A blocked address, or an error of our own (a key that no longer decrypts), is a failure.
 * The provider's reason never contains the key (some hosts echo the `Authorization` header).
 *
 * @param err - What the list, key-endpoint or model call threw.
 * @param secret - The key that was sent, to redact; undefined when it was never read.
 * @returns The failed or unfinished outcome.
 */
export function failedKeyCheck(err: unknown, secret: string | undefined): ConnectionVerifyResult {
  const failed = (error: string): ConnectionVerifyResult => ({ verified: false, error: redactSecret(error, secret), note: null });
  if (err instanceof ProviderError) {
    if (err.providerCode === 'SSRF_BLOCKED') return failed(`${err.message}. Check this credential's base URL — it must be a public address.`);
    if (err.status === 401 || err.status === 403) return failed(err.message);
    return { verified: false, error: null, note: KEY_TEST_UNFINISHED };
  }
  if (err instanceof AppError) return failed(err.message);
  // `fetch` rejects with a TypeError when it cannot connect; the headers deadline aborts with a
  // TimeoutError or AbortError.
  if (err instanceof TypeError || (err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError'))) {
    return { verified: false, error: null, note: KEY_TEST_UNFINISHED };
  }
  return failed(err instanceof Error ? err.message : 'Could not test the key.');
}
