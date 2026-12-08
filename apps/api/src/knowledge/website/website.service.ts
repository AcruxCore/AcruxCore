import { audit } from '../../shared/audit';
import prisma from '../../shared/db/client';
import { FreePlanLockedError, NotFoundError } from '../../shared/errors';
import { assertDocumentsBase } from '../knowledge-kind';
import { assertMayIndex, type IndexingCaller } from '../../free-plan/indexing-caller';
import { KnowledgeRepository } from '../knowledge.repository';
import { loadFreePlanConfig } from '../../free-plan/free-plan.config';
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
   * Sets the base's sitemaps. A new sitemap, a changed list of URLs (a new order included, since
   * the order decides which pages fit the page limit) or a changed page limit queues a full crawl;
   * a changed refresh interval alone does not.
   *
   * @param userId - The editor, or null for an API-key caller (no audit row then).
   * @param caller - Who asked: a base on a managed (free) model needs an allowed caller, since
   *   every sitemap crawls and embeds on our key.
   * @returns The sitemap after the change.
   * @throws {NotFoundError} The base is not this team's.
   * @throws {AppError} 400 `KB_KIND_MISMATCH` for a tables base.
   * @throws {AppError} 403 `FREE_PLAN_LOCKED` for `refreshHours: 24` on a base that embeds on the free model.
   * @throws {ForbiddenError} 403 `FREE_MODEL_NOT_ALLOWED` for a base on a managed model and a
   *   caller that may not index on it (an API key); nothing is saved.
   */
  async put(teamId: string, userId: string | null, kbId: string, dto: PutSitemapDto, caller: IndexingCaller): Promise<SitemapDto> {
    const kb = assertDocumentsBase(await this.loadBase(teamId, kbId), 'A website sitemap');
    assertMayIndex(caller, kb.embeddingModel);
    const current = await this.repo.findForBase(teamId, kbId);
    // Only a change to daily is refused: a sitemap already saved as daily keeps running.
    if (dto.refreshHours === 24 && current?.refreshHours !== 24 && kb.embeddingModel?.managed && loadFreePlanConfig() !== null) {
      throw new FreePlanLockedError();
    }
    // An older client knows one sitemap: sending back the first saved one (to change the page
    // limit, say) must not drop the others, and the crawl that follows delete their pages.
    const keepList = 'fromSingleUrl' in dto && current !== null && current.urls[0] === dto.urls[0];
    const data = {
      urls: keepList ? current.urls : dto.urls,
      maxPages: dto.maxPages ?? current?.maxPages ?? DEFAULT_SITEMAP_PAGES,
      refreshHours: dto.refreshHours === undefined ? (current?.refreshHours ?? null) : dto.refreshHours,
    };
    let { row, before } = await this.repo.upsert(teamId, kbId, userId, data);
    if (!before || !sameList(before.urls, data.urls) || before.maxPages !== data.maxPages) row = await this.request(row.id, true);
    if (userId) {
      void audit(prisma, { teamId, actorId: userId, event: 'knowledge_sitemap_saved', metadata: { knowledgeBaseId: kbId, urls: data.urls } });
    }
    return toSitemapDto(row);
  }

  /**
   * Asks for a crawl now.
   *
   * @param full - True re-fetches every listed page; false fetches only new pages and pages
   *   whose `<lastmod>` is newer.
   * @param caller - Who asked. The crawls a saved sitemap schedules itself are not asked for here
   *   and stay allowed.
   * @returns The sitemap: `queued`, or still `running` when a crawl is under way (the next one
   *   starts when it ends).
   * @throws {NotFoundError} The base is not this team's, or has no sitemap.
   * @throws {ForbiddenError} 403 `FREE_MODEL_NOT_ALLOWED` for a base on a managed model and a
   *   caller that may not index on it (an API key).
   */
  async crawl(teamId: string, kbId: string, full: boolean, caller: IndexingCaller): Promise<SitemapDto> {
    assertMayIndex(caller, (await this.loadBase(teamId, kbId)).embeddingModel);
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
      void audit(prisma, { teamId, actorId: userId, event: 'knowledge_sitemap_deleted', metadata: { knowledgeBaseId: kbId, urls: current.urls } });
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

// True when both lists hold the same URLs in the same order.
function sameList(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((u, i) => u === b[i]);
}
