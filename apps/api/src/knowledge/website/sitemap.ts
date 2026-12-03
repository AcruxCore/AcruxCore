import { gunzipSync } from 'node:zlib';
import { XMLParser } from 'fast-xml-parser';
import { ValidationError } from '../../shared/errors';

/** Largest sitemap read, after decompression, in bytes (20 MB; the protocol allows 50 MB). */
export const MAX_SITEMAP_BYTES = 20 * 1024 * 1024;

/** One page listed in a sitemap. */
export interface SitemapUrl {
  loc: string;
  /** The page's `<lastmod>`, or null when it has none or it is not a date. */
  lastmod: Date | null;
}

/** A parsed sitemap: either a list of pages or an index of more sitemaps. */
export type ParsedSitemap = { kind: 'urls'; urls: SitemapUrl[] } | { kind: 'index'; sitemaps: string[] };

const parser = new XMLParser({ ignoreAttributes: true, removeNSPrefix: true, parseTagValue: false, processEntities: true });

const asArray = <T>(v: T | T[] | undefined): T[] => (v === undefined ? [] : Array.isArray(v) ? v : [v]);

/**
 * Parses a sitemap or sitemap index (sitemaps.org protocol). A gzipped body (`.xml.gz`, found by
 * its magic bytes, not its name) is decompressed first, up to {@link MAX_SITEMAP_BYTES}.
 *
 * @param body - The bytes the server sent.
 * @returns The listed pages in document order, or the listed child sitemaps.
 * @throws {ValidationError} When the body is not a `<urlset>` or `<sitemapindex>`, or is too large
 *   once decompressed.
 */
export function parseSitemap(body: Buffer): ParsedSitemap {
  let xml = body;
  if (body.length > 1 && body[0] === 0x1f && body[1] === 0x8b) {
    try {
      xml = gunzipSync(body, { maxOutputLength: MAX_SITEMAP_BYTES });
    } catch {
      throw new ValidationError('The sitemap is gzipped but could not be decompressed, or is larger than 20 MB.');
    }
  }
  let doc: Record<string, unknown>;
  try {
    doc = parser.parse(xml.toString('utf8')) as Record<string, unknown>;
  } catch {
    throw new ValidationError('This is not a sitemap: the file is not valid XML.');
  }
  const index = doc.sitemapindex as { sitemap?: unknown } | undefined;
  if (index && typeof index === 'object') {
    const sitemaps = asArray(index.sitemap as Array<{ loc?: unknown }> | { loc?: unknown })
      .map((s) => (typeof s?.loc === 'string' ? s.loc.trim() : ''))
      .filter(Boolean);
    return { kind: 'index', sitemaps };
  }
  const urlset = doc.urlset as { url?: unknown } | undefined;
  if (urlset !== undefined && (typeof urlset === 'object' || urlset === '')) {
    const urls = asArray((urlset as { url?: unknown }).url as Array<Record<string, unknown>> | Record<string, unknown>)
      .map((u) => ({ loc: typeof u?.loc === 'string' ? u.loc.trim() : '', lastmod: parseDate(u?.lastmod) }))
      .filter((u) => u.loc !== '');
    return { kind: 'urls', urls };
  }
  throw new ValidationError('This is not a sitemap: it has no <urlset> or <sitemapindex>.');
}

function parseDate(v: unknown): Date | null {
  if (typeof v !== 'string' || v.trim() === '') return null;
  const d = new Date(v.trim());
  return Number.isNaN(d.getTime()) ? null : d;
}

/**
 * Whether a listed page belongs to the sitemap's site: http or https, and the same host, where
 * `www.` and the bare domain count as one host. Subdomains are other sites.
 *
 * @param pageUrl - A `<loc>` from the sitemap.
 * @param sitemapUrl - The sitemap's own URL.
 * @returns True when the crawler may fetch the page for this sitemap.
 */
export function sameSite(pageUrl: string, sitemapUrl: string): boolean {
  let page: URL;
  let sitemap: URL;
  try {
    page = new URL(pageUrl);
    sitemap = new URL(sitemapUrl);
  } catch {
    return false;
  }
  if (page.protocol !== 'http:' && page.protocol !== 'https:') return false;
  const bare = (h: string) => h.toLowerCase().replace(/^www\./, '');
  return bare(page.hostname) === bare(sitemap.hostname);
}
