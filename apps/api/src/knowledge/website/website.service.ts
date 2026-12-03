import { audit } from '../../shared/audit';
import prisma from '../../shared/db/client';
import { NotFoundError } from '../../shared/errors';
import { assertDocumentsBase } from '../knowledge-kind';
import { KnowledgeRepository } from '../knowledge.repository';
import { enqueueCrawl } from './crawl.queue';
import { WebsiteRepository } from './website.repository';
import { DEFAULT_SITEMAP_PAGES, toSitemapDto, type PutSitemapDto, type SitemapDto } from './website.types';

/** A documents base's website: its sitemap, and the crawls that read it. */
export class WebsiteService {
  constructor(
    private readonly repo = new WebsiteRepository(),
    private readonly knowledge = new KnowledgeRepository(),
  ) {}

  /**
   * @returns The base's sitemap, or null when it has none.
   * @throws {NotFoundError} The base is not this team's.
   */
  async get(teamId: string, kbId: string): Promise<SitemapDto | null> {
    await this.loadBase(teamId, kbId);
    const row = await this.repo.findForBase(teamId, kbId);
    return row ? toSitemapDto(row) : null;
  }

  /**
   * Sets the base's sitemap. A new sitemap, or a changed URL or page limit, queues a full crawl;
   * a changed refresh interval alone does not.
   *
   * @param userId - The editor, or null for an API-key caller (no audit row then).
   * @returns The sitemap after the change.
   * @throws {NotFoundError} The base is not this team's.
   * @throws {AppError} 400 `KB_KIND_MISMATCH` for a tables base.
   */
  async put(teamId: string, userId: string | null, kbId: string, dto: PutSitemapDto): Promise<SitemapDto> {
    assertDocumentsBase(await this.loadBase(teamId, kbId), 'A website sitemap');
    const current = await this.repo.findForBase(teamId, kbId);
    const data = {
      url: dto.url,
      maxPages: dto.maxPages ?? current?.maxPages ?? DEFAULT_SITEMAP_PAGES,
      refreshHours: dto.refreshHours === undefined ? (current?.refreshHours ?? null) : dto.refreshHours,
    };
    let { row, before } = await this.repo.upsert(teamId, kbId, userId, data);
    if (!before || before.url !== data.url || before.maxPages !== data.maxPages) row = await this.request(row.id, true);
    if (userId) {
      void audit(prisma, { teamId, actorId: userId, event: 'knowledge_sitemap_saved', metadata: { knowledgeBaseId: kbId, url: data.url } });
    }
    return toSitemapDto(row);
  }

  /**
   * Asks for a crawl now.
   *
   * @param full - True re-fetches every listed page; false fetches only new pages and pages
   *   whose `<lastmod>` is newer.
   * @returns The sitemap: `queued`, or still `running` when a crawl is under way (the next one
   *   starts when it ends).
   * @throws {NotFoundError} The base is not this team's, or has no sitemap.
   */
  async crawl(teamId: string, kbId: string, full: boolean): Promise<SitemapDto> {
    await this.loadBase(teamId, kbId);
    const current = await this.repo.findForBase(teamId, kbId);
    if (!current) throw new NotFoundError('This knowledge base has no sitemap. Save one first.');
    return toSitemapDto(await this.request(current.id, full));
  }

  /**
   * Removes the sitemap and the pages it added. Pages the team pushed and uploaded files stay.
   *
   * @throws {NotFoundError} The base is not this team's, or has no sitemap.
   */
  async remove(teamId: string, userId: string | null, kbId: string): Promise<void> {
    await this.loadBase(teamId, kbId);
    const current = await this.repo.findForBase(teamId, kbId);
    if (!current) throw new NotFoundError('This knowledge base has no sitemap.');
    await this.repo.deleteWithPages(current.id, kbId);
    if (userId) {
      void audit(prisma, { teamId, actorId: userId, event: 'knowledge_sitemap_deleted', metadata: { knowledgeBaseId: kbId, url: current.url } });
    }
  }

  private async request(id: string, full: boolean) {
    const { row, queueNow } = await this.repo.request(id, full, new Date());
    if (queueNow) await enqueueCrawl({ teamId: row.teamId, sitemapId: row.id });
    return row;
  }

  private async loadBase(teamId: string, kbId: string) {
    const kb = await this.knowledge.findById(teamId, kbId);
    if (!kb) throw new NotFoundError('Knowledge base not found.');
    return kb;
  }
}
