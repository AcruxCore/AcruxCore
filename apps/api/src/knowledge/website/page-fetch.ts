import { request as undiciRequest, type Dispatcher } from 'undici';
import { createSsrfSafeDispatcher, SsrfError } from '../../tools/execute/safe-fetch';

/**
 * Sent with every crawler request. Names the bot and links the guide, so a site owner who
 * sees it in their logs can find out what it is.
 */
export const CRAWLER_USER_AGENT =
  'Mozilla/5.0 (compatible; AcruxCoreBot/1.0; +https://docs.acruxcore.com/docs/guides/add-a-website-to-a-knowledge-base)';

/** The robots.txt user-agent token the crawler obeys. */
export const CRAWLER_TOKEN = 'AcruxCoreBot';

/** Most redirects followed for one request. */
export const MAX_REDIRECTS = 5;

/** Per-request time limit, connection to last byte, in ms. */
export const PAGE_TIMEOUT_MS = 15_000;

/** What a fetch returned. */
export interface FetchedPage {
  /** HTTP status of the last response. */
  status: number;
  /** The URL after redirects. */
  finalUrl: string;
  /** Lower-cased media type without parameters, e.g. `text/html`; '' when absent. */
  contentType: string;
  body: Buffer;
}

/** A fetch the crawler refused or could not finish; `message` is shown to the team. */
export class PageFetchError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PageFetchError';
  }
}

/**
 * GETs a URL for the crawler. Every hop, the first and each redirect target, goes through the
 * SSRF guard tool calls use: the host is resolved, refused if any address is private, loopback,
 * link-local or a metadata address, and the connection is pinned to the checked address. At most
 * {@link MAX_REDIRECTS} redirects are followed. The body is read until `maxBytes` and refused
 * past it, so a huge page is never held whole.
 *
 * @param url - An absolute http(s) URL.
 * @param maxBytes - Largest body accepted.
 * @param timeoutMs - Time limit for the whole request, redirects included.
 * @returns The final response; any status, so the caller decides what a 404 means.
 * @throws {PageFetchError} A blocked address, too many redirects, a body over `maxBytes`, a
 *   timeout, or a network error.
 */
export async function fetchPage(url: string, maxBytes: number, timeoutMs = PAGE_TIMEOUT_MS): Promise<FetchedPage> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let current = url;
  try {
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      let dispatcher: Dispatcher & { close(): Promise<void> };
      try {
        ({ dispatcher } = await createSsrfSafeDispatcher(current));
      } catch (err) {
        if (err instanceof SsrfError) throw new PageFetchError(`Refused ${current}: ${err.message}`);
        throw err;
      }
      try {
        const res = await undiciRequest(current, {
          method: 'GET',
          headers: { 'user-agent': CRAWLER_USER_AGENT, accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8' },
          dispatcher,
          signal: controller.signal,
        });
        const location = res.headers.location;
        if (res.statusCode >= 300 && res.statusCode < 400 && location) {
          await res.body.dump();
          current = new URL(Array.isArray(location) ? location[0]! : location, current).toString();
          continue;
        }
        const body = await readCapped(res.body, maxBytes, current);
        const type = res.headers['content-type'];
        const contentType = (Array.isArray(type) ? type[0] : type ?? '').split(';')[0]!.trim().toLowerCase();
        return { status: res.statusCode, finalUrl: current, contentType, body };
      } finally {
        await dispatcher.close();
      }
    }
    throw new PageFetchError(`More than ${MAX_REDIRECTS} redirects from ${url}.`);
  } catch (err) {
    if (err instanceof PageFetchError) throw err;
    if (controller.signal.aborted) throw new PageFetchError(`${current} did not answer within ${Math.round(timeoutMs / 1000)} seconds.`);
    throw new PageFetchError(`Could not fetch ${current}: ${err instanceof Error ? err.message : String(err)}`);
  } finally {
    clearTimeout(timer);
  }
}

async function readCapped(body: Dispatcher.ResponseData['body'], maxBytes: number, url: string): Promise<Buffer> {
  const parts: Buffer[] = [];
  let size = 0;
  for await (const chunk of body) {
    const buf = chunk as Buffer;
    size += buf.length;
    if (size > maxBytes) {
      body.destroy();
      throw new PageFetchError(`${url} is larger than ${Math.round(maxBytes / (1024 * 1024))} MB.`);
    }
    parts.push(buf);
  }
  return Buffer.concat(parts);
}
