import robotsParser from 'robots-parser';
import { CRAWLER_TOKEN, fetchPage } from './page-fetch';

/** Largest robots.txt read, in bytes (RFC 9309 asks crawlers to read at least 500 KiB). */
const MAX_ROBOTS_BYTES = 512 * 1024;

/** What robots.txt says about one page: allowed, or refused with the reason shown to the team. */
export type RobotsVerdict = { allowed: true } | { allowed: false; reason: string };

/** Stored on a page its origin's robots.txt disallows. */
export const ROBOTS_DISALLOWED_MESSAGE = "The site's robots.txt does not allow crawling this page.";

type OriginRules =
  | { kind: 'rules'; robots: ReturnType<typeof robotsParser> }
  | { kind: 'allow-all' }
  | { kind: 'disallow-all'; reason: string };

/**
 * The robots.txt rules for one crawl, read once per origin (scheme, host and port) the crawl
 * visits. A sitemap's pages may sit on another origin of the same site, `www.` or the bare
 * host, or the other scheme, and robots.txt applies only to its own origin, so each page is
 * judged by the robots.txt of the origin it is fetched from.
 *
 * What the fetch answered decides, as RFC 9309 section 2.3.1 says: a 2xx is parsed; a 4xx
 * means there are no rules (everything allowed); a 5xx, a timeout or a network error means
 * the file is unreachable, and nothing on that origin is crawled.
 *
 * One instance per crawl: robots.txt is read again on the next crawl.
 */
export class RobotsRules {
  private readonly byOrigin = new Map<string, Promise<OriginRules>>();

  /**
   * @param url - An absolute http(s) page URL.
   * @returns Whether the crawler may fetch the page, and if not, why.
   */
  async check(url: string): Promise<RobotsVerdict> {
    const origin = new URL(url).origin;
    let rules = this.byOrigin.get(origin);
    if (!rules) {
      rules = load(origin);
      this.byOrigin.set(origin, rules);
    }
    const r = await rules;
    if (r.kind === 'allow-all') return { allowed: true };
    if (r.kind === 'disallow-all') return { allowed: false, reason: r.reason };
    // robots-parser answers undefined only for a URL of another origin, which cannot happen here.
    return r.robots.isAllowed(url, CRAWLER_TOKEN) === false ? { allowed: false, reason: ROBOTS_DISALLOWED_MESSAGE } : { allowed: true };
  }
}

async function load(origin: string): Promise<OriginRules> {
  const robotsUrl = `${origin}/robots.txt`;
  let status: number;
  let body: Buffer;
  try {
    ({ status, body } = await fetchPage(robotsUrl, MAX_ROBOTS_BYTES));
  } catch (err) {
    const why = err instanceof Error ? err.message : String(err);
    return { kind: 'disallow-all', reason: `The site's robots.txt could not be read (${why}), so its pages are not crawled until it can be.` };
  }
  if (status >= 200 && status < 300) return { kind: 'rules', robots: robotsParser(robotsUrl, body.toString('utf8')) };
  if (status >= 500) {
    return { kind: 'disallow-all', reason: `The site's robots.txt answered HTTP ${status}, so its pages are not crawled until it can be read.` };
  }
  return { kind: 'allow-all' };
}
