import { ValidationError } from '../../shared/errors';

/** One DNS label: letters, digits and inner hyphens, 1–63 characters. */
const LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

/**
 * Turns what a person typed or pasted into the stored form of an allowed domain.
 *
 * A pasted URL is accepted, because people copy the address bar: the scheme, the path and
 * the port are dropped and the host is lowercased. A leading `*.` stays and means "any
 * subdomain". A wildcard anywhere else is refused, as is anything that is not a host name.
 *
 * @param raw - One domain as entered, e.g. `https://Shop.Example.com/help` or `*.example.org`.
 * @returns The host, e.g. `shop.example.com` or `*.example.org`.
 * @throws {ValidationError} When the value is not a host name.
 */
export function normalizeDomain(raw: string): string {
  let v = raw.trim().toLowerCase();
  v = v.replace(/^[a-z][a-z0-9+.-]*:\/\//, '');
  v = v.split(/[/?#]/)[0] ?? '';
  v = v.replace(/:\d+$/, '').replace(/\.$/, '');
  const wildcard = v.startsWith('*.');
  const host = wildcard ? v.slice(2) : v;
  const labels = host.split('.');
  if (!host || host.length > 253 || !labels.every((l) => LABEL.test(l))) {
    throw new ValidationError(`"${raw.trim()}" is not a domain. Enter a host name such as example.com or *.example.com.`);
  }
  return wildcard ? `*.${host}` : host;
}

/**
 * Whether a browser `Origin` header belongs to one of the allowed domains.
 *
 * `example.com` matches that host only. `*.example.com` matches any subdomain of it and not
 * the bare domain. The origin's scheme and port are ignored. An opaque origin (`null`, sent by
 * sandboxed frames and `file:` pages) or a malformed one never matches.
 *
 * @param origin - The request's `Origin` header value.
 * @param domains - Allowed domains in the form {@link normalizeDomain} returns.
 * @returns `true` when the origin's host matches an entry.
 */
export function originAllowed(origin: string, domains: string[]): boolean {
  let host: string;
  try {
    host = new URL(origin).hostname.toLowerCase();
  } catch {
    return false;
  }
  if (!host) return false;
  return domains.some((d) => (d.startsWith('*.') ? host.endsWith(`.${d.slice(2)}`) : host === d));
}
