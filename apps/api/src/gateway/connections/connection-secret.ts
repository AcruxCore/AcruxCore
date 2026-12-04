import { loadFreePlanConfig } from '../../free-plan/free-plan.config';
import { CredentialUnusableError, FreeModelsUnavailableError } from '../../shared/errors';
import { decryptStoredSecret } from './crypto';

/** The fields of a connection row that decide where its key comes from. */
export interface ConnectionSecretSource {
  /** True on the free plan's managed connection, whose key is never stored. */
  managed: boolean;
  /** The encrypted key; null only on a managed row. */
  secretCiphertext: Uint8Array | null;
  /** Shown in the failure message, so the reader knows which credential to fix. */
  label: string;
}

/**
 * The one place a provider connection's API key is read. A team's own connection decrypts its
 * stored key; the managed connection the free plan provides reads `PLATFORM_OPENROUTER_API_KEY`
 * at call time, so rotating or removing our key is an env change and no team row holds it.
 *
 * @param conn - The connection row (or the parts of it this needs).
 * @returns The plaintext key, for the outbound provider call only. Never log or return it.
 * @throws {FreeModelsUnavailableError} 503 FREE_MODELS_UNAVAILABLE for a managed connection while the platform key
 *   is unset (a self-hoster removed it after teams were given managed rows).
 * @throws {CredentialUnusableError} 409 when a team's own key cannot be decrypted with the current
 *   `GATEWAY_ENCRYPTION_KEY`, or the row holds no key at all.
 */
export function resolveConnectionSecret(conn: ConnectionSecretSource): string {
  if (conn.managed) {
    const apiKey = loadFreePlanConfig()?.apiKey;
    if (!apiKey) {
      throw new FreeModelsUnavailableError();
    }
    return apiKey;
  }
  if (conn.secretCiphertext === null) {
    // Only a managed row is written without a key; a team's own row missing one is broken data.
    throw new CredentialUnusableError(
      `The provider credential "${conn.label}" has no stored key. Reconnect it under Gateway → Credentials, then retry.`,
    );
  }
  return decryptStoredSecret(conn.secretCiphertext, 'provider_credential', conn.label);
}
