import { Prisma, type KnowledgeDocument, type KnowledgeSitemap } from '@prisma/client';
import prisma from '../../shared/db/client';
import type { CrawlSummary } from './website.types';

/** A crawl left `running` or `queued` for longer than this is treated as lost (a worker that died). */
export const CRAWL_STALE_HOURS = 2;

/** The fields of a website page the crawler compares against. */
export type PageRow = Pick<KnowledgeDocument, 'id' | 'sourceUrl' | 'source' | 'status' | 'chunkCount' | 'contentHash' | 'sitemapLastmod' | 'updatedAt'>;

/** All database access for website sitemaps and the pages they add. */
export class WebsiteRepository {
  /** @returns The base's sitemap, or null. */
  findForBase(teamId: string, knowledgeBaseId: string): Promise<KnowledgeSitemap | null> {
    return prisma.knowledgeSitemap.findFirst({ where: { teamId, knowledgeBaseId } });
  }

  /** @returns The sitemap, or null; for the worker, which has only the id. */
  findById(id: string): Promise<KnowledgeSitemap | null> {
    return prisma.knowledgeSitemap.findUnique({ where: { id } });
  }

  /**
   * Creates or updates the base's sitemap.
   *
   * @returns The row and the URLs and page limit it had before (null when it is new).
   */
  async upsert(
    teamId: string,
    knowledgeBaseId: string,
    userId: string | null,
    data: { urls: string[]; maxPages: number; refreshHours: number | null },
  ): Promise<{ row: KnowledgeSitemap; before: { urls: string[]; maxPages: number } | null }> {
    return prisma.$transaction(async (tx) => {
      const before = await tx.knowledgeSitemap.findUnique({ where: { knowledgeBaseId } });
      const row = await tx.knowledgeSitemap.upsert({
        where: { knowledgeBaseId },
        create: { teamId, knowledgeBaseId, createdBy: userId, ...data },
        update: data,
      });
      return { row, before: before ? { urls: before.urls, maxPages: before.maxPages } : null };
    });
  }

  /**
   * Deletes the sitemap and the pages it added; pushed and uploaded documents stay. The sitemap
   * row goes first: a running crawl's {@link createPage} locks that row, so it either sees the
   * row gone, or stores its page before this delete, which then removes the page with the rest.
   */
  async deleteWithPages(id: string, knowledgeBaseId: string): Promise<void> {
    await prisma.$transaction([
      prisma.knowledgeSitemap.delete({ where: { id } }),
      prisma.knowledgeDocument.deleteMany({ where: { knowledgeBaseId, source: 'sitemap' } }),
    ]);
  }

  /**
   * @param id - The sitemap a crawl is reading.
   * @param urls - The URLs that crawl reads, in order.
   * @returns True while the sitemap exists and still has exactly those URLs in that order; false
   *   once the team deleted it (or its base) or saved another list, so the crawl should stop.
   */
  async isLive(id: string, urls: string[]): Promise<boolean> {
    return (await prisma.knowledgeSitemap.count({ where: { id, urls: { equals: urls } } })) === 1;
  }

  /**
   * Records a crawl request. A sitemap with a crawl running (started within
   * {@link CRAWL_STALE_HOURS}) stays `running`: the end of that crawl sees the newer
   * `requested_at` and queues the next one. Otherwise it becomes `queued`.
   *
   * @param full - Ask for a full crawl; once asked, the next crawl is full whatever later requests say.
   * @returns The row after the request, and whether the caller should queue a job now.
   */
  async request(id: string, full: boolean, now: Date): Promise<{ row: KnowledgeSitemap; queueNow: boolean }> {
    return prisma.$transaction(async (tx) => {
      const [locked] = await tx.$queryRaw<Array<{ status: string; started_at: Date | null }>>(
        Prisma.sql`SELECT status::text AS status, started_at FROM knowledge_sitemaps WHERE id = ${id}::uuid FOR UPDATE`,
      );
      if (!locked) throw new Error(`Sitemap ${id} is gone.`);
      const running = locked.status === 'running' && locked.started_at !== null && locked.started_at > staleBefore(now);
      const row = await tx.knowledgeSitemap.update({
        where: { id },
        data: { requestedAt: now, ...(full ? { fullRequested: true } : {}), ...(running ? {} : { status: 'queued' }) },
      });
      return { row, queueNow: !running };
    });
  }

  /**
   * Takes a queued crawl: `queued` to `running`, and resets the full-crawl flag.
   *
   * @returns The row and whether this crawl is full, or null when the sitemap is not `queued`
   *   (gone, already taken by another job, or running).
   */
  async claim(id: string, now: Date): Promise<{ row: KnowledgeSitemap; full: boolean } | null> {
    return prisma.$transaction(async (tx) => {
      const [locked] = await tx.$queryRaw<Array<{ status: string; full_requested: boolean }>>(
        Prisma.sql`SELECT status::text AS status, full_requested FROM knowledge_sitemaps WHERE id = ${id}::uuid FOR UPDATE`,
      );
      if (!locked || locked.status !== 'queued') return null;
      const row = await tx.knowledgeSitemap.update({ where: { id }, data: { status: 'running', startedAt: now, fullRequested: false } });
      return { row, full: locked.full_requested };
    });
  }

  /**
   * Ends a crawl. When a request arrived after it started, the sitemap goes back to `queued`.
   *
   * @param summary - The crawl's counts; null keeps the previous summary (the sitemap could not be read).
   * @returns True when the sitemap was set to `queued` and the caller must queue a job.
   */
  async finish(id: string, startedAt: Date, summary: CrawlSummary | null, error: string | null, now: Date): Promise<boolean> {
    return prisma.$transaction(async (tx) => {
      const [locked] = await tx.$queryRaw<Array<{ requested_at: Date | null }>>(
        Prisma.sql`SELECT requested_at FROM knowledge_sitemaps WHERE id = ${id}::uuid FOR UPDATE`,
      );
      if (!locked) return false;
      const again = locked.requested_at !== null && locked.requested_at > startedAt;
      await tx.knowledgeSitemap.update({
        where: { id },
        data: {
          status: again ? 'queued' : 'idle',
          finishedAt: now,
          lastError: error,
          ...(summary ? { lastSummary: summary as unknown as Prisma.InputJsonValue } : {}),
        },
      });
      return again;
    });
  }

  /**
   * @returns Ids of sitemaps to queue now: idle ones whose refresh interval has passed since
   *   their last crawl ended, and ones left `running` or `queued` for over {@link CRAWL_STALE_HOURS}.
   */
  async due(now: Date): Promise<string[]> {
    const stale = staleBefore(now);
    const rows = await prisma.$queryRaw<Array<{ id: string }>>(Prisma.sql`
      SELECT id FROM knowledge_sitemaps
      WHERE (status = 'idle' AND refresh_hours IS NOT NULL
             AND (finished_at IS NULL OR finished_at + make_interval(hours => refresh_hours) <= ${now}))
         OR (status = 'running' AND (started_at IS NULL OR started_at < ${stale}))
         OR (status = 'queued' AND (requested_at IS NULL OR requested_at < ${stale}))`);
    return rows.map((r) => r.id);
  }

  /** @returns Every document in the base that has a source URL, keyed by it. */
  async pages(knowledgeBaseId: string): Promise<Map<string, PageRow>> {
    const rows = await prisma.knowledgeDocument.findMany({
      where: { knowledgeBaseId, sourceUrl: { not: null } },
      select: { id: true, sourceUrl: true, source: true, status: true, chunkCount: true, contentHash: true, sitemapLastmod: true, updatedAt: true },
    });
    return new Map(rows.map((r) => [r.sourceUrl!, r]));
  }

  /**
   * Stores a new page for a running crawl, only while its sitemap still exists with the URLs the
   * crawl reads. The sitemap row is locked (`FOR SHARE`) while the page is stored, so a delete of
   * the sitemap cannot slip between the check and the insert (see {@link deleteWithPages}). A
   * document with the same URL created meanwhile (a push) wins.
   *
   * @param sitemap - The crawl's sitemap id and URLs.
   * @param data - The page; its `knowledgeBaseId` and `sourceUrl` must be set.
   * @returns The new document's id; `taken` when the URL was taken; `gone` when the sitemap was
   *   deleted or its URLs changed, so the crawl must stop.
   */
  async createPage(
    sitemap: { id: string; urls: string[] },
    data: Prisma.KnowledgeDocumentUncheckedCreateInput & { sourceUrl: string },
  ): Promise<{ id: string } | 'taken' | 'gone'> {
    return prisma.$transaction(async (tx) => {
      const live = await tx.$queryRaw<Array<{ id: string }>>(
        Prisma.sql`SELECT id FROM knowledge_sitemaps WHERE id = ${sitemap.id}::uuid AND urls = ${sitemap.urls}::text[] FOR SHARE`,
      );
      if (live.length === 0) return 'gone';
      // skipDuplicates, not a caught P2002: a failed insert would abort the whole transaction.
      const { count } = await tx.knowledgeDocument.createMany({ data: [data], skipDuplicates: true });
      if (count === 0) return 'taken';
      const row = await tx.knowledgeDocument.findUniqueOrThrow({
        where: { knowledgeBaseId_sourceUrl: { knowledgeBaseId: data.knowledgeBaseId, sourceUrl: data.sourceUrl } },
        select: { id: true },
      });
      return { id: row.id };
    });
  }

  /**
   * Updates a page the crawl owns: still a `sitemap` document and not being indexed. A page the
   * team pushed meanwhile, or one indexing, is left alone; a `pending` or `processing` page not
   * updated since `stuckBefore` counts as not indexing (its job was lost), so it can be retried.
   *
   * @param stuckBefore - A `pending`/`processing` page last updated before this is taken over.
   * @returns True when the page was updated.
   */
  async updatePage(id: string, data: Prisma.KnowledgeDocumentUncheckedUpdateManyInput, stuckBefore: Date): Promise<boolean> {
    const { count } = await prisma.knowledgeDocument.updateMany({
      where: {
        id,
        source: 'sitemap',
        OR: [{ status: { notIn: ['pending', 'processing'] } }, { updatedAt: { lt: stuckBefore } }],
      },
      data,
    });
    return count === 1;
  }

  /**
   * Deletes the base's sitemap pages whose URL is not in `keep`.
   *
   * @returns How many were deleted.
   */
  async deleteUnlisted(knowledgeBaseId: string, keep: string[]): Promise<number> {
    const { count } = await prisma.knowledgeDocument.deleteMany({
      where: { knowledgeBaseId, source: 'sitemap', sourceUrl: { notIn: keep } },
    });
    return count;
  }
}

function staleBefore(now: Date): Date {
  return new Date(now.getTime() - CRAWL_STALE_HOURS * 3_600_000);
}
