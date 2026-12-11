import { dirname, join } from 'node:path';
import { Readability } from '@mozilla/readability';
import { parseHTML } from 'linkedom';
import TurndownService from 'turndown';
// No type declarations are published for the GFM plugin; it exports `gfm(service)`.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { gfm } = require('turndown-plugin-gfm') as { gfm: TurndownService.Plugin };

/**
 * Fewer words of main text than this and a page counts as unread (`needs_content`). A page that
 * builds its text with JavaScript keeps 0 or 1 words here (an empty root `<div>`, "Loading...";
 * the `<noscript>` notice is dropped), while a short page of plain HTML, such as a shop's
 * contact or team page, keeps 20 or more. The bar sits between the two, so short pages are read.
 */
export const MIN_PAGE_WORDS = 10;

/** Above this share of link text, Defuddle may have fallen back to the whole page, menus included. */
const LINK_HEAVY_SHARE = 0.5;

/** A web page's main text. */
export interface ExtractedPage {
  /** The page's `<title>`, or '' when it has none. */
  title: string;
  /** The main content as Markdown, starting with the title as a `#` heading when there is one. */
  markdown: string;
  /** Words in `markdown`. */
  words: number;
}

type DefuddleFn = (
  html: string,
  url: string,
  options: { markdown: boolean; useAsync: boolean; removeImages: boolean },
) => Promise<{ title?: string; content: string }>;

let defuddle: DefuddleFn | null = null;

/**
 * Loads Defuddle's Node entry by its file path. The package exports `defuddle/node` for
 * `import` only, but the file itself is CommonJS, so `require` works once the export map is
 * bypassed.
 */
function loadDefuddle(): DefuddleFn {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  defuddle ??= (require(join(dirname(require.resolve('defuddle')), 'node.js')) as { Defuddle: DefuddleFn }).Defuddle;
  return defuddle;
}

const turndown = new TurndownService({ headingStyle: 'atx', codeBlockStyle: 'fenced', bulletListMarker: '-' });
turndown.use(gfm);
turndown.remove(['script', 'style', 'noscript', 'img', 'picture', 'svg']);

const countWords = (s: string): number => s.split(/\s+/).filter(Boolean).length;

/**
 * Decodes one Cloudflare-protected email address: the first byte is the key, and every later
 * byte is a character XOR the key.
 *
 * @param hex - The encoded address (`data-cfemail`, or the part after `email-protection#`).
 * @returns The address, or null when `hex` is not a valid encoding.
 */
function decodeCfEmail(hex: string): string | null {
  if (!/^(?:[0-9a-f]{2}){2,}$/i.test(hex)) return null;
  const key = parseInt(hex.slice(0, 2), 16);
  let out = '';
  for (let i = 2; i < hex.length; i += 2) out += String.fromCharCode(parseInt(hex.slice(i, i + 2), 16) ^ key);
  return /^[^\s@<>"]+@[^\s@<>"]+$/.test(out) ? out : null;
}

/** The attribute Cloudflare puts on a protected address's element. */
const CFEMAIL_ATTR = 'data-cfemail="';

/** Most characters of an element's opening tag before the attribute, after it, and of its content. */
const MAX_ELEMENT_PART_CHARS = 1000;

/**
 * Most `data-cfemail` attributes looked at on one page. A real page has a handful; the cap keeps
 * a page made of millions of them linear.
 */
const MAX_PROTECTED_ELEMENTS = 200;

/** One protected element starting exactly at `lastIndex`, with every part bounded. */
const PROTECTED_ELEMENT = new RegExp(
  `<(span|a)\\b[^>]{0,${MAX_ELEMENT_PART_CHARS}}?\\b${CFEMAIL_ATTR}([0-9a-fA-F]{2,${MAX_ELEMENT_PART_CHARS}})"[^>]{0,${MAX_ELEMENT_PART_CHARS}}>[\\s\\S]{0,${MAX_ELEMENT_PART_CHARS}}?<\\/\\1>`,
  'y',
);

/**
 * Replaces each `<a|span … data-cfemail="…">…</a|span>` with the address it hides.
 *
 * It starts only from occurrences of the attribute and matches with bounded parts. An unbounded
 * pattern (`<(span|a)\b[^>]*\bdata-cfemail=…`) re-scanned the rest of the page from every `<a`:
 * 120 KB of `<a ` took 2.8 s, so a 10 MB page would block the shared worker for hours.
 */
function decodeProtectedElements(html: string): string {
  let out = '';
  let from = 0;
  let seen = 0;
  for (let at = html.indexOf(CFEMAIL_ATTR); at !== -1 && seen < MAX_PROTECTED_ELEMENTS; seen++) {
    const windowStart = Math.max(from, at - MAX_ELEMENT_PART_CHARS);
    const lt = html.slice(windowStart, at).lastIndexOf('<');
    if (lt !== -1) {
      PROTECTED_ELEMENT.lastIndex = windowStart + lt;
      const match = PROTECTED_ELEMENT.exec(html);
      const email = match ? decodeCfEmail(match[2]!) : null;
      if (match && email) {
        out += html.slice(from, match.index) + email;
        from = match.index + match[0].length;
        at = html.indexOf(CFEMAIL_ATTR, from);
        continue;
      }
    }
    at = html.indexOf(CFEMAIL_ATTR, at + 1);
  }
  return out + html.slice(from);
}

/**
 * Replaces Cloudflare's email protection with the real addresses. Cloudflare encodes each
 * address with a new random key on every request, so without this a page behind it never hashes
 * the same twice and would be embedded again on every crawl.
 *
 * @param html - The page's HTML.
 * @returns The HTML with `mailto:` links and plain addresses.
 */
export function decodeCloudflareEmails(html: string): string {
  return decodeProtectedElements(html).replace(/href="(?:https?:\/\/[^"\/]+)?\/cdn-cgi\/l\/email-protection#([0-9a-fA-F]+)"/g, (whole, hex: string) => {
      const email = decodeCfEmail(hex);
      return email ? `href="mailto:${email}"` : whole;
    });
}

/**
 * Rewrites every relative link in a parsed page to an absolute URL. Defuddle resolves links
 * itself, but Readability reads a linkedom document that has no page URL, so without this the
 * fallback keeps links such as `/security` that lead nowhere once an agent quotes them.
 * Fragment-only links and links with a scheme (`mailto:`, `https:`) are left alone; an href that
 * does not parse is left as it is.
 *
 * @param doc - The parsed page; changed in place.
 * @param pageUrl - The page's URL, the base for relative links.
 */
function absolutizeLinks(doc: ReturnType<typeof parseHTML>['document'], pageUrl: string): void {
  // linkedom types querySelectorAll's result loosely; every match is an element with attributes.
  for (const a of Array.from(doc.querySelectorAll('a[href]')) as Array<{ getAttribute(n: string): string | null; setAttribute(n: string, v: string): void }>) {
    const href = a.getAttribute('href') ?? '';
    if (href.startsWith('#') || /^[a-z][a-z0-9+.-]*:/i.test(href)) continue;
    try {
      a.setAttribute('href', new URL(href, pageUrl).href);
    } catch {
      // An href that is not a URL stays as the page wrote it.
    }
  }
}

/**
 * Share of the Markdown that sits inside `[text](url)` links. Neither part may contain its own
 * opening bracket, so each failed match stops at the next bracket: with `[^\]]*` a page of
 * unclosed `[` re-scanned to the end from each one, which grew with the square of the page.
 */
function linkShare(markdown: string): number {
  if (markdown.length === 0) return 0;
  const linked = (markdown.match(/\[[^[\]]*\]\([^()]*\)/g) ?? []).join('').length;
  return linked / markdown.length;
}

/**
 * Keeps a page's main text as Markdown. Defuddle does the work: it keeps product descriptions,
 * tables and code blocks that Mozilla Readability drops (tested on 25 pages from five sites, see
 * the website knowledge base spec). Its third-party fallback (`useAsync`) is off, so the page
 * never leaves the server, and images are dropped, since they are not searched. When more than
 * half of Defuddle's output is link text, it may have kept the site's menus (it does on short
 * index pages): Mozilla Readability's result is used instead when it has fewer words, since
 * kept menus only add words. Cloudflare-protected email addresses are decoded first (see
 * {@link decodeCloudflareEmails}).
 *
 * @param html - The page's HTML.
 * @param url - The page's URL, used to resolve relative links.
 * @returns The title, Markdown and its word count; few words means the page needs JavaScript or
 *   has little text (see {@link MIN_PAGE_WORDS}).
 */
export async function extractPage(rawHtml: string, url: string): Promise<ExtractedPage> {
  const html = decodeCloudflareEmails(rawHtml);
  const result = await loadDefuddle()(html, url, { markdown: true, useAsync: false, removeImages: true });
  let title = (result.title ?? '').trim();
  let body = result.content.trim();
  if (linkShare(body) > LINK_HEAVY_SHARE) {
    const { document } = parseHTML(html);
    absolutizeLinks(document, url);
    const article = new Readability(document as unknown as Document).parse();
    const readable = (article?.textContent ?? '').trim();
    if (article?.content && readable !== '' && countWords(readable) < countWords(body)) {
      body = turndown.turndown(article.content).trim();
      title = (article.title ?? title).trim();
    }
  }
  const markdown = title ? `# ${title}\n\n${body}` : body;
  return { title, markdown: markdown.trim(), words: countWords(body) };
}
