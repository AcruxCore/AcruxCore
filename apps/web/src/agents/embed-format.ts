/**
 * Splits the allowed-domains box into hosts. People paste addresses from the browser bar,
 * so a scheme, a path and a port are dropped here; the API normalizes again and refuses a
 * value that is not a host.
 *
 * @param text - The textarea's value: one domain per line, or separated by commas.
 * @returns The hosts, lowercased, without duplicates, in the order typed.
 */
export function parseDomainLines(text: string): string[] {
  const out: string[] = [];
  for (const raw of text.split(/[\n,]/)) {
    const v = raw
      .trim()
      .toLowerCase()
      .replace(/^[a-z][a-z0-9+.-]*:\/\//, '')
      .split(/[/?#]/)[0]!
      .replace(/:\d+$/, '');
    if (v && !out.includes(v)) out.push(v);
  }
  return out;
}

/**
 * @param publicId - The embed's public id.
 * @param origin - Where the dashboard is served, which also serves `/widget.js`.
 * @returns The tag a site pastes before `</body>`.
 */
export function snippetFor(publicId: string, origin: string): string {
  return `<script src="${origin}/widget.js" data-agent="${publicId}" async></script>`;
}
