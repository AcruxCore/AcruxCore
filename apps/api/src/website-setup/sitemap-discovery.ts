import robotsParser from 'robots-parser';
import { fetchPage } from '../knowledge/website/page-fetch';
import { MAX_SITEMAP_BYTES, parseSitemap } from '../knowledge/website/sitemap';
import { siteHost } from './site-host';
import type { DiscoverSitemapResult } from './website-setup.types';

/** Time limit for each request discovery makes, redirects included, in ms. */
export const DISCOVERY_TIMEOUT_MS = 5_000;

/** Largest robots.txt read, in bytes, as the crawler reads it. */
const MAX_ROBOTS_BYTES = 512 * 1024;

/** Most `Sitemap:` lines of a robots.txt tried, so a long list cannot hold the request for minutes. */
const MAX_ROBOTS_SITEMAPS = 3;

/** Where a site keeps its sitemap when robots.txt names none, in the order tried. */
const WELL_KNOWN_PATHS = ['/sitemap.xml', '/sitemap_index.xml'] as const;

/**
 * Finds a website's sitemap, for the setup screen (spec section 6). In order: the address itself
 * when it has a path (a person may paste the sitemap's own URL); `sitemap.xml` then
 * `sitemap_index.xml` in each folder of the address's path, nearest first and the root excluded
 * (a site that lives under a path, such as a GitHub Pages project site at `/shop/`); the
 * `Sitemap:` lines of the site's `robots.txt`; then `/sitemap.xml`, then `/sitemap_index.xml`. The first one that answers
 * 2xx with a `<urlset>` or `<sitemapindex>` wins; a page that is not a sitemap does not count, so
 * a single-page app that answers every path with its HTML shell is not mistaken for one.
 *
 * Every request goes through the crawler's SSRF-guarded fetch, with
 * {@link DISCOVERY_TIMEOUT_MS} each. A failed request (refused address, timeout, network error)
 * is a miss, never an error.
 *
 * @param siteUrl - An absolute http(s) URL of the site or of a sitemap.
 * @returns The sitemap's URL, or null, and every URL requested in order.
 * @throws {ValidationError} 400 when the site's host is not a plain host name; nothing is requested.
 */
export async function discoverSitemap(siteUrl: string): Promise<DiscoverSitemapResult> {
  siteHost(siteUrl);
  const site = new URL(siteUrl);
  const tried: string[] = [];
  const seen = new Set<string>();
  const attempt = async (url: string): Promise<boolean> => {
    if (seen.has(url)) return false;
    seen.add(url);
    tried.push(url);
    return isSitemap(url);
  };

  if (site.pathname !== '/' || site.search !== '') {
    if (await attempt(site.toString())) return { sitemapUrl: site.toString(), tried };
  }

  for (const folder of pathFolders(site.pathname)) {
    for (const file of WELL_KNOWN_PATHS) {
      const url = `${site.origin}${folder}${file}`;
      if (await attempt(url)) return { sitemapUrl: url, tried };
    }
  }

  const robotsUrl = `${site.origin}/robots.txt`;
  tried.push(robotsUrl);
  for (const url of (await robotsSitemaps(robotsUrl)).slice(0, MAX_ROBOTS_SITEMAPS)) {
    if (await attempt(url)) return { sitemapUrl: url, tried };
  }

  for (const path of WELL_KNOWN_PATHS) {
    const url = `${site.origin}${path}`;
    if (await attempt(url)) return { sitemapUrl: url, tried };
  }
  return { sitemapUrl: null, tried };
}

/**
 * @param pathname - A URL's path, such as `/shop/repairs/prices.html`.
 * @returns Every folder above the last `/`, nearest first, without the root and without a
 *   trailing slash: `['/shop/repairs', '/shop']`. A path with one segment (`/about`) has none.
 */
function pathFolders(pathname: string): string[] {
  const parts = pathname.split('/').slice(1, -1).filter(Boolean);
  return parts.map((_, i) => `/${parts.slice(0, parts.length - i).join('/')}`);
}

/** @returns The http(s) URLs the robots.txt lists on `Sitemap:` lines; none when it cannot be read. */
async function robotsSitemaps(robotsUrl: string): Promise<string[]> {
  try {
    const { status, body } = await fetchPage(robotsUrl, MAX_ROBOTS_BYTES, DISCOVERY_TIMEOUT_MS);
    if (status < 200 || status >= 300) return [];
    return robotsParser(robotsUrl, body.toString('utf8'))
      .getSitemaps()
      .map((u) => {
        try {
          return new URL(u, robotsUrl).toString();
        } catch {
          return '';
        }
      })
      .filter((u) => /^https?:\/\//i.test(u));
  } catch {
    return [];
  }
}

/** @returns True when the URL answers 2xx with a body that parses as a sitemap or sitemap index. */
async function isSitemap(url: string): Promise<boolean> {
  try {
    const { status, body } = await fetchPage(url, MAX_SITEMAP_BYTES, DISCOVERY_TIMEOUT_MS);
    if (status < 200 || status >= 300) return false;
    parseSitemap(body);
    return true;
  } catch {
    return false;
  }
}
