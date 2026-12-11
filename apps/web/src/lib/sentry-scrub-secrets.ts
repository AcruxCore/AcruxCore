import type { Breadcrumb, ErrorEvent, TransactionEvent } from '@sentry/core';

/**
 * What replaces a secret. Sentry's own server-side scrubber uses the same marker, so a scrubbed
 * value reads the same whichever side removed it.
 */
export const SENTRY_FILTERED = '[Filtered]';

/**
 * Query parameters whose value works as a credential: `token` is the password-reset and first-run
 * token Better Auth puts in our links; the others are the OAuth names, kept in case a provider
 * callback ever lands on a web page.
 */
const SECRET_PARAM_NAMES = 'token|code|access_token|refresh_token|id_token';

// `%(?:25)*XX` matches a character percent-encoded any number of times, so a page URL nested
// inside another URL (GA4's `dl=`, a `next=` redirect) is scrubbed too.
const ENC = (hex: string): string => `%(?:25)*${hex}`;

/** `?token=abc` / `&token=abc` / `#token=abc`, written plainly. */
const PLAIN_PARAM = new RegExp(`([?&#;](?:${SECRET_PARAM_NAMES})=)[^&#\\s"']*`, 'gi');

/** The same, percent-encoded inside another URL: `%3Ftoken%3Dabc%26…`. */
const ENCODED_PARAM = new RegExp(
  `((?:${ENC('3F')}|${ENC('26')}|${ENC('23')})(?:${SECRET_PARAM_NAMES})${ENC('3D')})` +
    `(?:(?!${ENC('26')}|${ENC('23')})[^&#\\s"'])*`,
  'gi',
);

/** `/invite/<token>`: the invite link carries its token as a path segment, not a parameter. */
const PLAIN_INVITE_PATH = /(\/invite\/)[^/?#&\s"']+/gi;

/** The same path, percent-encoded inside another URL: `%2Finvite%2F<token>`. */
const ENCODED_INVITE_PATH = new RegExp(
  `(${ENC('2F')}invite${ENC('2F')})(?:(?!${ENC('2F')}|${ENC('3F')}|${ENC('26')}|${ENC('23')})[^/?#&\\s"'])+`,
  'gi',
);

/**
 * Replace every credential found in a string (a URL, or text that contains one) with
 * {@link SENTRY_FILTERED}.
 *
 * @param value - Any string; one without a secret comes back unchanged.
 * @returns The string with each secret query value and invite-path token replaced.
 */
export function scrubSecretsInString(value: string): string {
  return value
    .replace(PLAIN_PARAM, `$1${SENTRY_FILTERED}`)
    .replace(ENCODED_PARAM, `$1${SENTRY_FILTERED}`)
    .replace(PLAIN_INVITE_PATH, `$1${SENTRY_FILTERED}`)
    .replace(ENCODED_INVITE_PATH, `$1${SENTRY_FILTERED}`);
}

/** True for `{}`-style objects; class instances (Errors, DOM nodes) are left alone. */
function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object') return false;
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/**
 * Scrub every string inside a Sentry event or breadcrumb, in place.
 *
 * A walk over the whole payload rather than a list of known fields: the page URL reaches an event
 * through `request.url`, breadcrumb `from`/`to`/`url`, span data and tags, and a field list would
 * miss whichever one the SDK adds next.
 *
 * @param value - A Sentry payload: plain objects, arrays and primitives. Class instances are
 *   skipped, and a cycle is visited once.
 * @param seen - Objects already visited; callers leave it out.
 * @returns The same value, with its strings scrubbed (a top-level string is returned scrubbed).
 */
export function scrubSecrets<T>(value: T, seen: WeakSet<object> = new WeakSet()): T {
  if (typeof value === 'string') return scrubSecretsInString(value) as T;
  if (Array.isArray(value)) {
    if (seen.has(value)) return value;
    seen.add(value);
    for (let i = 0; i < value.length; i += 1) value[i] = scrubSecrets(value[i], seen);
    return value;
  }
  if (isPlainObject(value)) {
    if (seen.has(value)) return value;
    seen.add(value);
    const record: Record<string, unknown> = value;
    for (const key of Object.keys(record)) record[key] = scrubSecrets(record[key], seen);
  }
  return value;
}

/**
 * Hooks for `Sentry.init` that remove credentials from everything the browser sends: errors,
 * performance transactions and breadcrumbs. Sentry's server also scrubs `token` query values, but
 * only after the value has left the browser, and only while that project setting stays on; it
 * never caught the invite token, which sits in the path.
 */
export const SENTRY_PRIVACY_HOOKS = {
  beforeSend: (event: ErrorEvent): ErrorEvent => scrubSecrets(event),
  beforeSendTransaction: (event: TransactionEvent): TransactionEvent => scrubSecrets(event),
  beforeBreadcrumb: (breadcrumb: Breadcrumb): Breadcrumb => scrubSecrets(breadcrumb),
};
