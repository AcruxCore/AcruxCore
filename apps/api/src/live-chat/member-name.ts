/** Shown to a visitor when a teammate has no usable display name. */
export const FALLBACK_MEMBER_NAME = 'Someone from the team';

/**
 * The name a visitor sees for a teammate: only the first word of the display name.
 *
 * An account created without a name stores the email as its display name, so a word holding
 * `@` is never shown: a visitor must not learn a teammate's email address.
 *
 * @param displayName - The user's display name; may be null, blank or an email address.
 * @returns The first whitespace-separated word, or {@link FALLBACK_MEMBER_NAME} when there is
 *   none or it contains `@`.
 */
export function firstName(displayName: string | null): string {
  const word = displayName?.trim().split(/\s+/)[0];
  return word && !word.includes('@') ? word : FALLBACK_MEMBER_NAME;
}
