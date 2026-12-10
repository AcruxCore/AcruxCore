import { DISPOSABLE_EMAIL_DOMAINS_SOURCE } from './disposable-email-domains.data';

/**
 * Domains no account may sign up from in production, on top of the bundled
 * disposable list.
 *
 * - `euploading.com` is the disposable inbox scripted sign-ups on acruxcore.com
 *   used. The bundled list has it too; naming it here keeps it blocked even if a
 *   refresh of that list ever drops it.
 * - The `example.*` domains are reserved (RFC 2606) and can never receive mail,
 *   so an account there can never verify and only ever belongs to a script. They
 *   are not "disposable", so the bundled list does not hold them.
 */
export const DEFAULT_BLOCKED_EMAIL_DOMAINS: readonly string[] = [
  'euploading.com',
  'example.com',
  'example.net',
  'example.org',
];

/**
 * The manual blocked-domain list for this process: the defaults in production,
 * plus any extras everywhere.
 *
 * The defaults apply in production only, like the bundled disposable list. The
 * repo's own end-to-end helpers, audit scripts and test fixtures sign up with
 * `example.com` against a development or test server, and blocking it there
 * would fail them all on their first request.
 *
 * Extras are added, never substituted, so setting the variable cannot unblock a
 * default by accident.
 *
 * @param raw - `AUTH_BLOCKED_EMAIL_DOMAINS`: optional, comma-separated extra
 *   domains. A leading `@`, spaces, case and a trailing comma are all tolerated.
 * @param nodeEnv - `NODE_ENV`.
 * @returns Lowercased domains without a leading `@`, deduplicated.
 */
export function resolveBlockedEmailDomains(raw: string | undefined, nodeEnv: string | undefined): string[] {
  const extras = (raw ?? '')
    .split(',')
    .map((d) => d.trim().toLowerCase().replace(/^@/, ''))
    .filter(Boolean);
  const defaults = nodeEnv === 'production' ? DEFAULT_BLOCKED_EMAIL_DOMAINS : [];
  return [...new Set([...defaults, ...extras])];
}

/**
 * The domain of an address: what follows the last `@`, since a quoted local part
 * may itself hold one.
 */
function domainOf(email: string): string {
  return email.slice(email.lastIndexOf('@') + 1).trim().toLowerCase();
}

/**
 * Whether an address belongs to a blocked domain or one of its subdomains.
 *
 * @param email - Any address.
 * @param blocked - Lowercased domains, from {@link resolveBlockedEmailDomains}.
 * @returns True for `x@euploading.com` and `x@mail.euploading.com`; false for
 *   `x@noteuploading.com`, which is a different domain.
 */
export function isBlockedEmailDomain(email: string, blocked: readonly string[]): boolean {
  const domain = domainOf(email);
  return blocked.some((d) => domain === d || domain.endsWith(`.${d}`));
}

let disposable: Set<string> | null = null;

/**
 * Whether an address belongs to a domain on the bundled disposable-email list
 * (about 11,000 throwaway-inbox services), or to a subdomain of one.
 *
 * The list ships with the code (`disposable-email-domains.data.ts`, refreshed by
 * `npm run update:disposable-domains`), so a sign-up never waits on, or sends
 * the address to, an outside service. Parsed into a Set on first use.
 *
 * @param email - Any address.
 * @returns True for `x@mailinator.com` or `x@in.mailinator.com`; false for
 *   `x@gmail.com`.
 */
export function isDisposableEmailDomain(email: string): boolean {
  disposable ??= new Set(DISPOSABLE_EMAIL_DOMAINS_SOURCE.split('\n').filter(Boolean));
  const labels = domainOf(email).split('.');
  // `a.b.mailinator.com` → check it, then `b.mailinator.com`, then `mailinator.com`.
  for (let i = 0; i < labels.length - 1; i++) {
    if (disposable.has(labels.slice(i).join('.'))) return true;
  }
  return false;
}
