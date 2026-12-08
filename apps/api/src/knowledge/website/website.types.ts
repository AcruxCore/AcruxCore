import { z } from 'zod';
import type { KnowledgeSitemap } from '@prisma/client';
import { isBlockedUrlLiteral } from '../../tools/execute/safe-fetch';

/** Pages one crawl reads when the team sets no limit. */
export const DEFAULT_SITEMAP_PAGES = 200;
/** Most pages one crawl may read. */
export const MAX_SITEMAP_PAGES = 1000;
/** Refresh intervals a team can pick, in hours: daily and weekly. */
export const REFRESH_HOURS = [24, 168] as const;

/** An absolute http(s) URL that is not a literal private address. Hostnames are checked again when fetched. */
export const WebUrlSchema = z
  .string()
  .trim()
  .max(2048, 'The URL is longer than 2048 characters.')
  .url('Send an absolute URL, such as https://example.com/sitemap.xml.')
  .refine((u) => /^https?:\/\//i.test(u), 'Only http and https URLs can be crawled.')
  .refine((u) => !isBlockedUrlLiteral(u), 'This address is not allowed: private, loopback and link-local addresses cannot be crawled.');

/** Most sitemaps one base reads. */
export const MAX_SITEMAPS = 10;

/**
 * Body of `PUT /knowledge-bases/:id/sitemap`. The sitemaps come as `urls` (a list, read in order)
 * or as `url` (one sitemap, the form older clients send); exactly one of the two. The result
 * always carries `urls`, and `fromSingleUrl` when it came as `url`: an older client that sends
 * back the first saved sitemap (what `GET` returns as `url`) keeps the whole saved list.
 */
export const PutSitemapSchema = z
  .object({
    url: WebUrlSchema.optional(),
    urls: z
      .array(WebUrlSchema)
      .min(1, 'Send at least one sitemap URL.')
      .max(MAX_SITEMAPS, `At most ${MAX_SITEMAPS} sitemaps.`)
      .refine((urls) => new Set(urls).size === urls.length, 'The same sitemap URL is listed twice.')
      .optional(),
    maxPages: z.number().int().min(1).max(MAX_SITEMAP_PAGES, `At most ${MAX_SITEMAP_PAGES} pages.`).optional(),
    refreshHours: z
      .union([z.literal(REFRESH_HOURS[0]), z.literal(REFRESH_HOURS[1]), z.null()], {
        errorMap: () => ({ message: 'Use 24 (daily), 168 (weekly) or null (only when you ask).' }),
      })
      .optional(),
  })
  .refine((b) => (b.url === undefined) !== (b.urls === undefined), { message: 'Send either url or urls, not both.', path: ['urls'] })
  .transform(({ url, urls, ...rest }) => (urls ? { ...rest, urls } : { ...rest, urls: [url!], fromSingleUrl: true as const }));
export type PutSitemapDto = z.infer<typeof PutSitemapSchema>;

/** Body of `POST /knowledge-bases/:id/sitemap/crawl`. */
export const CrawlRequestSchema = z.object({
  /** True re-fetches every listed page; otherwise only new pages and pages with a newer `<lastmod>`. */
  full: z.boolean().optional(),
});

/** What the last finished crawl did, page by page. */
export interface CrawlSummary {
  /** Pages the crawl kept from the sitemap: same site, up to the page limit. */
  listed: number;
  /** Listed pages with no `<lastmod>`: a refresh never re-fetches them. */
  withoutLastmod: number;
  added: number;
  updated: number;
  /** Fetched, and the text had not changed. */
  unchanged: number;
  /** Not fetched: a refresh with no newer `<lastmod>`, a pushed page, or one still being indexed. */
  skipped: number;
  /** Pages that left the sitemap and were deleted. */
  removed: number;
  needsContent: number;
  failed: number;
  /** `free_plan` when the team's page allowance cut new pages from this crawl; absent otherwise. */
  limitedBy?: 'free_plan' | null;
}

/** A base's sitemaps as the API returns them. */
export interface SitemapDto {
  knowledgeBaseId: string;
  /** The sitemap URLs, read in this order. */
  urls: string[];
  /** The first of {@link urls}, kept for clients that read one sitemap. */
  url: string;
  maxPages: number;
  refreshHours: number | null;
  /** `queued` and `running` mean a crawl is waiting or under way. */
  status: string;
  requestedAt: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  /** Why the last crawl stopped before reading pages (the sitemap could not be read). */
  lastError: string | null;
  lastSummary: CrawlSummary | null;
  /** `free_plan` when the last crawl left new pages out because of the free plan's page limit. */
  limitedBy: 'free_plan' | null;
}

/**
 * @param row - A sitemap row.
 * @returns Its API shape.
 */
export function toSitemapDto(row: KnowledgeSitemap): SitemapDto {
  const summary = row.lastSummary as CrawlSummary | null; // written only by the crawl, as a CrawlSummary
  return {
    knowledgeBaseId: row.knowledgeBaseId,
    urls: row.urls,
    url: row.urls[0]!, // the column is never empty: every write goes through PutSitemapSchema
    maxPages: row.maxPages,
    refreshHours: row.refreshHours,
    status: row.status,
    requestedAt: row.requestedAt?.toISOString() ?? null,
    startedAt: row.startedAt?.toISOString() ?? null,
    finishedAt: row.finishedAt?.toISOString() ?? null,
    lastError: row.lastError,
    lastSummary: summary,
    limitedBy: summary?.limitedBy ?? null,
  };
}
