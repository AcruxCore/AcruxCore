/** What replaces the key wherever a provider's answer repeated it. */
const REDACTED = '[redacted]';

/**
 * Removes a key from text a provider wrote. Some hosts echo the Authorization header in a 401
 * body, and that body becomes the key check's `verifyError`, which the API returns and the
 * dashboard shows.
 *
 * @param text - The provider's message.
 * @param secret - The key that was sent; an empty or undefined secret changes nothing.
 * @returns `text` with every occurrence of `secret` replaced by `[redacted]`.
 */
export function redactSecret(text: string, secret: string | undefined): string {
  return secret ? text.split(secret).join(REDACTED) : text;
}
