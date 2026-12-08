import { createHash } from 'node:crypto';
import type { Job } from 'bullmq';
import type { KnowledgeSitemap } from '@prisma/client';
import { KnowledgeRepository } from '../knowledge.repository';
import { positiveIntFromEnv } from '../../shared/env';
import { enqueueManyOrFail, KB_INGEST_STALE_MINUTES } from '../ingest/enqueue-or-fail';
import { extractText } from '../ingest/extract-text';
import { freePdfPageCap, remainingAllowance } from '../../free-plan/content-allowance';
import { holdsAllowance } from '../../free-plan/holds-allowance';
import { MAX_DOCUMENT_BYTES } from '../documents/documents.types';
import { ValidationError } from '../../shared/errors';
import { extractPage, MIN_PAGE_WORDS } from './extract-page';
import { fetchPage, PageFetchError } from './page-fetch';
import { RobotsRules } from './robots-rules';
import { MAX_SITEMAP_BYTES, parseSitemap, sameSite, type SitemapUrl } from './sitemap';
import { CRAWL_DUE_JOB, enqueueCrawl, type KbCrawlJobData } from './crawl.queue';
import { CRAWL_STALE_HOURS, WebsiteRepository, type PageRow } from './website.repository';
import type { CrawlSummary } from './website.types';

const sites = new WebsiteRepository();
const knowledge = new KnowledgeRepository();

/** Most child sitemaps read from one sitemap index. */
export const MAX_CHILD_SITEMAPS = 50;
/** Pages fetched at once within one crawl, to keep the load on the team's site low. */
const PAGE_CONCURRENCY = 2;

/**
 * Default wall-clock limit for one crawl, in seconds (1 hour). A crawl holds one of the crawl
 * worker's few slots, so a slow site with a thousand pages could otherwise hold it for hours.
 * Set `KB_CRAWL_TIME_BUDGET_SECONDS` to change it.
 */
export const DEFAULT_CRAWL_TIME_BUDGET_SECONDS = 3600;

/**
 * The most `KB_CRAWL_TIME_BUDGET_SECONDS` may raise the limit to: 30 minutes under
 * {@link CRAWL_STALE_HOURS}, after which the due check takes a running crawl for a dead one
 * and starts a second crawl of the same sitemap beside it.
 */
export const MAX_CRAWL_TIME_BUDGET_SECONDS = CRAWL_STALE_HOURS * 3600 - 30 * 60;

/** Stored on a page with fewer than {@link MIN_PAGE_WORDS} words. */
export const NEEDS_CONTENT_MESSAGE =
  'Too little text found on this page; it may build its text with JavaScript. Send its text with POST /knowledge-bases/:id/documents and { "sourceUrl", "text" }.';

/**
 * Runs one crawl job, or the due check, by job name. The worker's entry point for `kb-crawl`.
 *
 * @param job - A `crawl` job with {@link KbCrawlJobData}, or the repeatable `crawl-due` job.
 */
export async function processKbCrawlJob(job: Job<KbCrawlJobData | Record<string, never>>): Promise<void> {
  if (job.name === CRAWL_DUE_JOB) {
    await queueDueCrawls(new Date());
    return;
  }
  await processKbCrawl(job.data as KbCrawlJobData);
}

/**
 * Queues every sitemap whose refresh is due, and every crawl left `running` or `queued` by a
 * worker that died (see {@link WebsiteRepository.due}). A due refresh is never full.
 *
 * @param now - The time to judge due-ness against.
 * @returns How many crawls were queued.
 */
export async function queueDueCrawls(now: Date): Promise<number> {
  let queued = 0;
  for (const id of await sites.due(now)) {
    const { row, queueNow } = await sites.request(id, false, now);
    if (queueNow && (await enqueueCrawl({ teamId: row.teamId, sitemapId: row.id }))) queued++;
  }
  return queued;
}

/**
 * Ends a crawl: stores the summary or error, and, when someone asked for a crawl while this one
 * ran, sets the sitemap back to `queued` and queues the next crawl.
 *
 * @param sitemapId - The sitemap.
 * @param startedAt - When this crawl started; a request after it means another crawl.
 * @param result - The counts (null keeps the previous ones) and the error, if the crawl stopped early.
 * @returns True when another crawl was queued.
 */
export async function finishCrawl(
  sitemapId: string,
  startedAt: Date,
  result: { summary: CrawlSummary | null; error: string | null },
): Promise<boolean> {
  const again = await sites.finish(sitemapId, startedAt, result.summary, result.error, new Date());
  if (again) {
    const row = await sites.findById(sitemapId);
    if (row) await enqueueCrawl({ teamId: row.teamId, sitemapId });
  }
  return again;
}

/**
 * Crawls one sitemap. Only a sitemap in `queued` is taken, so a second job for the same
 * sitemap does nothing.
 *
 * 1. Each sitemap is read in the saved order (a sitemap index one level deep), keeping http(s)
 *    pages on that sitemap's site, each URL once, up to the page limit across all of them. If
 *    any sitemap cannot be read, or lists no page on its site, nothing changes and the error is
 *    stored.
 * 2. Each listed page is checked (two at a time):
 *    - a page the team pushed, or one being indexed, is skipped. A page left `pending` or
 *      `processing` for over {@link KB_INGEST_STALE_MINUTES} minutes is not being indexed: a
 *      crawl that died before queueing it left it there, so it is fetched and queued again;
 *    - in a refresh (not full), an existing page is skipped unless the sitemap's `<lastmod>` is
 *      newer than the stored one; a page with no `<lastmod>` is skipped, and only a full crawl
 *      fetches it again. A page whose last fetch failed is always retried;
 *    - the `robots.txt` of the page's own origin (read once per origin, see {@link RobotsRules})
 *      may forbid the page; it is then `failed`;
 *    - HTML is extracted (see {@link extractPage}), a PDF read as on upload; fewer than
 *      {@link MIN_PAGE_WORDS} words makes it `needs_content`;
 *    - text whose SHA-256 matches the stored one is `unchanged` and not embedded again.
 * 3. Sitemap pages no longer listed are deleted, and changed pages are queued for ingest.
 *
 * A crawl stops fetching once it has run for its time limit ({@link DEFAULT_CRAWL_TIME_BUDGET_SECONDS},
 * or `KB_CRAWL_TIME_BUDGET_SECONDS`), keeps what it read, and stores how many listed pages it did
 * not reach as its error. The next crawl adds the new ones among them; pages already stored are
 * re-read by a refresh only when their `<lastmod>` is newer, and by a full crawl.
 *
 * A crawl whose sitemap is deleted (or given other URLs) while it runs stops at once and
 * stores no more pages; see {@link WebsiteRepository.createPage}.
 *
 * @param data - The team and sitemap.
 */
export async function processKbCrawl(data: KbCrawlJobData): Promise<void> {
  const claimed = await sites.claim(data.sitemapId, new Date());
  if (!claimed) return;
  const startedAt = claimed.row.startedAt!;
  try {
    await crawl(claimed.row, claimed.full, startedAt);
  } catch (err) {
    // An unexpected failure (the database, not a page): end the crawl so it is not left running.
    await finishCrawl(claimed.row.id, startedAt, { summary: null, error: `The crawl stopped: ${messageOf(err)}` }).catch(() => undefined);
    throw err;
  }
}

async function crawl(sitemap: KnowledgeSitemap, full: boolean, startedAt: Date): Promise<void> {
  const kb = await knowledge.findById(sitemap.teamId, sitemap.knowledgeBaseId);
  if (!kb || kb.kind !== 'documents') {
    await finishCrawl(sitemap.id, startedAt, { summary: null, error: 'This knowledge base no longer takes documents.' });
    return;
  }

  let listed: SitemapUrl[];
  try {
    listed = await listPages(sitemap.urls, sitemap.maxPages);
  } catch (err) {
    await finishCrawl(sitemap.id, startedAt, { summary: null, error: messageOf(err) });
    return;
  }

  const robots = new RobotsRules();
  const existing = await sites.pages(kb.id);
  // The free plan's page limit is team-wide. Pages already in this base that hold allowance are
  // refreshed freely, so a crawl never removes anything because of it. A new page, or one that
  // failed with no chunks (see `holdsAllowance`), takes a slot just before it is fetched, and gives
  // it back when the fetch fails (an error page, a PDF over the page cap), since a failed page
  // counts for nothing. A page that finds no slot left is not read, and the crawl is `limitedBy`.
  let slots = await remainingAllowance(sitemap.teamId, 'websitePages', kb.id);
  const pdfCap = await freePdfPageCap(sitemap.teamId, kb.id);
  const overLimit = new Set<string>();
  const fullList = listed;
  const summary: CrawlSummary = {
    listed: listed.length,
    withoutLastmod: listed.filter((u) => u.lastmod === null).length,
    added: 0,
    updated: 0,
    unchanged: 0,
    skipped: 0,
    removed: 0,
    needsContent: 0,
    failed: 0,
  };
  const toIngest: string[] = [];
  // Set when the team deleted the sitemap, or saved other URLs, during this crawl.
  let gone = false;
  const stuckBefore = new Date(Date.now() - KB_INGEST_STALE_MINUTES * 60_000);

  // A page needs an allowance slot when a limit applies and it holds none yet (new, or failed with no chunks).
  const needsSlot = (u: SitemapUrl): boolean => {
    const doc = existing.get(u.loc);
    return slots !== null && !(doc && holdsAllowance(doc));
  };

  const visit = async (u: SitemapUrl): Promise<void> => {
    const doc = existing.get(u.loc);
    const indexing = doc !== undefined && (doc.status === 'pending' || doc.status === 'processing');
    const stuck = indexing && doc.updatedAt < stuckBefore;
    if (doc && (doc.source !== 'sitemap' || (indexing && !stuck))) {
      summary.skipped++;
      return;
    }
    if (doc && !full && doc.status !== 'failed' && !stuck && !newer(u.lastmod, doc.sitemapLastmod)) {
      summary.skipped++;
      return;
    }
    const takesSlot = needsSlot(u);
    if (takesSlot) {
      if (slots! <= 0) {
        overLimit.add(u.loc);
        return;
      }
      slots!--;
    }
    const outcome = await readPage(sitemap.teamId, u.loc, robots, pdfCap);
    const now = new Date();
    const common = { sitemapLastmod: u.lastmod, fetchedAt: now };
    if (outcome.kind === 'failed') {
      if (takesSlot) slots!++;
      summary.failed++;
      const saved = await save(sitemap, kb.id, doc, u.loc, { ...common, status: 'failed', error: outcome.error }, { title: '', text: '', mimeType: 'text/markdown' }, stuckBefore);
      if (saved === 'gone') gone = true;
      return;
    }
    const contentHash = createHash('sha256').update(outcome.text).digest('hex');
    if (outcome.kind === 'thin') {
      summary.needsContent++;
      const saved = await save(sitemap, kb.id, doc, u.loc, { ...common, status: 'needs_content', error: NEEDS_CONTENT_MESSAGE, contentHash }, outcome, stuckBefore);
      if (saved === 'gone') gone = true;
      return;
    }
    if (doc && doc.contentHash === contentHash && doc.status === 'ready') {
      summary.unchanged++;
      await sites.updatePage(doc.id, common, stuckBefore);
      return;
    }
    const saved = await save(sitemap, kb.id, doc, u.loc, { ...common, status: 'pending', error: null, contentHash }, outcome, stuckBefore);
    if (saved === 'gone') {
      gone = true;
      return;
    }
    if (saved === 'taken') {
      summary.skipped++;
      return;
    }
    if (doc) summary.updated++;
    else summary.added++;
    toIngest.push(saved.id);
  };

  const budgetSeconds = crawlTimeBudgetSeconds();
  const deadline = startedAt.getTime() + budgetSeconds * 1000;
  let notReached = 0;
  for (let i = 0; i < listed.length && !gone; i += PAGE_CONCURRENCY) {
    if (Date.now() >= deadline) {
      // A page that needed a slot when none is left could not have been read on the free plan,
      // so it is left out for the limit, not counted as not reached.
      for (const u of listed.slice(i)) {
        if (needsSlot(u) && slots! <= 0) overLimit.add(u.loc);
        else notReached++;
      }
      break;
    }
    if (!(await sites.isLive(sitemap.id, sitemap.urls))) {
      gone = true;
      break;
    }
    await Promise.all(listed.slice(i, i + PAGE_CONCURRENCY).map(visit));
  }
  if (gone) {
    // Pages stored before the change are queued (a deleted one is skipped by its job), but no
    // listed page is removed: the list belongs to a sitemap the team no longer has.
    if (toIngest.length > 0) await enqueueManyOrFail(knowledge, sitemap.teamId, toIngest);
    await finishCrawl(sitemap.id, startedAt, { summary: null, error: null });
    return;
  }
  if (overLimit.size > 0) {
    // Pages left out for the free plan's limit are not counted as listed, and the crawl says why
    // (left out otherwise, so a team off the free plan sees today's summary).
    const kept = listed.filter((u) => !overLimit.has(u.loc));
    summary.listed = kept.length;
    summary.withoutLastmod = kept.filter((u) => u.lastmod === null).length;
    summary.limitedBy = 'free_plan';
  }
  summary.removed = await sites.deleteUnlisted(kb.id, fullList.map((u) => u.loc));
  if (toIngest.length > 0) await enqueueManyOrFail(knowledge, sitemap.teamId, toIngest);
  const error =
    notReached > 0
      ? `The crawl stopped at its time limit of ${formatDuration(budgetSeconds)} before reading ${notReached} of the ${summary.listed} listed pages. The next crawl adds the new ones among them.`
      : null;
  await finishCrawl(sitemap.id, startedAt, { summary, error });
}

// The crawl time limit in seconds, read on every crawl so an operator restart or a test can change it.
function crawlTimeBudgetSeconds(): number {
  return Math.min(positiveIntFromEnv('KB_CRAWL_TIME_BUDGET_SECONDS') ?? DEFAULT_CRAWL_TIME_BUDGET_SECONDS, MAX_CRAWL_TIME_BUDGET_SECONDS);
}

function formatDuration(seconds: number): string {
  if (seconds % 60 !== 0) return `${seconds} second${seconds === 1 ? '' : 's'}`;
  const minutes = seconds / 60;
  return `${minutes} minute${minutes === 1 ? '' : 's'}`;
}

type PageOutcome =
  | { kind: 'ok' | 'thin'; title: string; text: string; mimeType: string }
  | { kind: 'failed'; error: string };

// Fetches and reads one page; never throws, so one bad page cannot stop the crawl.
async function readPage(teamId: string, url: string, robots: RobotsRules, pdfCap: number | undefined): Promise<PageOutcome> {
  const verdict = await robots.check(url);
  if (!verdict.allowed) return { kind: 'failed', error: verdict.reason };
  try {
    const res = await fetchPage(url, MAX_DOCUMENT_BYTES);
    if (res.status !== 200) return { kind: 'failed', error: `The page answered HTTP ${res.status}.` };
    let title = '';
    let text: string;
    let mimeType = 'text/markdown';
    let words: number;
    if (res.contentType === 'text/html' || res.contentType === 'application/xhtml+xml' || res.contentType === '') {
      const page = await extractPage(res.body.toString('utf8'), res.finalUrl);
      ({ title, words } = page);
      text = page.markdown;
    } else if (res.contentType === 'application/pdf') {
      text = await extractText(teamId, 'page.pdf', res.body, pdfCap);
      mimeType = 'application/pdf';
      words = text.split(/\s+/).filter(Boolean).length;
    } else {
      return { kind: 'failed', error: `The page is ${res.contentType}, not HTML or a PDF.` };
    }
    return { kind: words < MIN_PAGE_WORDS ? 'thin' : 'ok', title, text, mimeType };
  } catch (err) {
    return { kind: 'failed', error: messageOf(err) };
  }
}

// Creates or updates one page. Returns its id; `taken` when a push took the URL first (or the
// page is being indexed); `gone` when the crawl's sitemap was deleted or its URL changed.
async function save(
  sitemap: KnowledgeSitemap,
  knowledgeBaseId: string,
  doc: PageRow | undefined,
  url: string,
  fields: { status: 'pending' | 'failed' | 'needs_content'; error: string | null; contentHash?: string; sitemapLastmod: Date | null; fetchedAt: Date },
  page: { title: string; text: string; mimeType: string },
  stuckBefore: Date,
): Promise<{ id: string } | 'taken' | 'gone'> {
  const filename = (page.title || url).slice(0, 255);
  if (doc) {
    // A failed fetch keeps the stored text, so search still has the last good version.
    const content =
      fields.status === 'failed'
        ? {}
        : { text: page.text, contentHash: fields.contentHash!, sizeBytes: Buffer.byteLength(page.text), mimeType: page.mimeType, filename };
    return (await sites.updatePage(doc.id, { ...fields, ...content }, stuckBefore)) ? { id: doc.id } : 'taken';
  }
  const text = page.text;
  return sites.createPage(sitemap, {
    teamId: sitemap.teamId,
    knowledgeBaseId,
    source: 'sitemap',
    sourceUrl: url,
    filename,
    mimeType: page.mimeType,
    sizeBytes: Buffer.byteLength(text),
    text,
    contentHash: fields.contentHash ?? createHash('sha256').update(text).digest('hex'),
    status: fields.status,
    error: fields.error,
    sitemapLastmod: fields.sitemapLastmod,
    fetchedAt: fields.fetchedAt,
  });
}

// The listed pages of every sitemap, read in the given order: each page on its own sitemap's site,
// deduplicated across sitemaps, up to the limit. Sitemaps after the limit is reached are not read.
// A sitemap that cannot be read, or lists no page on its site, fails the whole list: a page missing
// from it would otherwise be deleted as no longer listed.
async function listPages(sitemapUrls: string[], maxPages: number): Promise<SitemapUrl[]> {
  const seen = new Set<string>();
  const kept: SitemapUrl[] = [];
  const named = sitemapUrls.length > 1;
  for (const sitemapUrl of sitemapUrls) {
    if (kept.length >= maxPages) break;
    const all = await readListed(sitemapUrl, maxPages - kept.length, named, (u) => !seen.has(u.loc) && sameSite(u.loc, sitemapUrl));
    const own = all.filter((u) => sameSite(u.loc, sitemapUrl));
    if (own.length === 0) {
      const host = new URL(sitemapUrl).hostname;
      const elsewhere = all.map((u) => hostOf(u.loc)).find((h) => h !== null && h !== host);
      const which = named ? `The sitemap ${sitemapUrl}` : 'The sitemap';
      throw new PageFetchError(
        elsewhere
          ? `${which} lists no pages on its own site (${host}). Its pages are on ${elsewhere}: use that site's sitemap instead.`
          : `${which} lists no pages on its own site (${host}).`,
      );
    }
    for (const u of own) {
      if (kept.length >= maxPages) break;
      if (seen.has(u.loc)) continue;
      seen.add(u.loc);
      kept.push(u);
    }
  }
  return kept;
}

// Every page one sitemap lists, in order, reading a sitemap index one level deep. `wanted` stops
// reading child sitemaps once twice that many usable pages are in hand. Only pages `usable` accepts
// count (on the sitemap's own site, not listed by an earlier sitemap), so an index whose first child
// repeats pages already kept still reads the children after it.
async function readListed(
  sitemapUrl: string,
  wanted: number,
  named: boolean,
  usable: (u: SitemapUrl) => boolean,
): Promise<SitemapUrl[]> {
  const top = await readSitemap(sitemapUrl, named);
  if (top.kind === 'urls') return top.urls;
  const all: SitemapUrl[] = [];
  let counted = 0;
  for (const child of top.sitemaps.filter((s) => sameSite(s, sitemapUrl)).slice(0, MAX_CHILD_SITEMAPS)) {
    if (counted >= wanted * 2) break;
    const parsed = await readSitemap(child, true);
    if (parsed.kind !== 'urls') continue;
    all.push(...parsed.urls);
    counted += parsed.urls.filter(usable).length;
  }
  return all;
}

// Fetches and parses one sitemap. A parse error names the sitemap when `named`, so a team with
// several can tell which one is broken.
async function readSitemap(url: string, named: boolean) {
  const res = await fetchPage(url, MAX_SITEMAP_BYTES);
  if (res.status !== 200) throw new PageFetchError(`The sitemap ${url} answered HTTP ${res.status}.`);
  try {
    return parseSitemap(res.body);
  } catch (err) {
    if (named && err instanceof ValidationError) throw new PageFetchError(`${url}: ${err.message}`);
    throw err;
  }
}

function hostOf(url: string): string | null {
  try {
    return new URL(url).hostname;
  } catch {
    return null;
  }
}

function newer(lastmod: Date | null, stored: Date | null): boolean {
  return lastmod !== null && (stored === null || lastmod.getTime() > stored.getTime());
}

function messageOf(err: unknown): string {
  return (err instanceof Error ? err.message : String(err)).slice(0, 2000);
}
