import { ValidationError } from '../shared/errors';

/** What a host name may hold once lowercased; URL parsing lets `{`, `_` and `[` through. */
const HOST_PATTERN = /^[a-z0-9.-]+$/;

/**
 * Returns the lowercased host of a site address, after checking it is a plain host name. The host
 * is copied into row names, a prompt and the widget's domains, so anything beyond letters, digits,
 * dots and hyphens (template braces, underscores, an IPv6 literal) is refused up front.
 *
 * @param siteUrl - An absolute http(s) URL that already passed the URL schema.
 * @returns The host, lowercased (an internationalized name is already in its `xn--` form).
 * @throws {ValidationError} 400 when the host holds any other character.
 */
export function siteHost(siteUrl: string): string {
  const host = new URL(siteUrl).hostname.toLowerCase();
  if (!HOST_PATTERN.test(host)) throw new ValidationError('Enter a website address such as example.com.');
  return host;
}
