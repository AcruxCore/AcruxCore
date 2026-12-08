import { FreePlanAnswerLimitError } from '../shared/errors';
import { loadFreePlanConfig } from './free-plan.config';
import type { FreePlanRepository } from './free-plan.repository';
import type { BaseLimits, PlanStatus } from './free-plan.types';
import { MAX_SITEMAP_PAGES } from '../knowledge/website/website.types';
import { MAX_DOCUMENT_BYTES, MAX_FILES_PER_UPLOAD } from '../knowledge/documents/documents.types';
import { MAX_PDF_PAGES } from '../knowledge/ingest/parse-document';
import { MAX_TABLE_FILES, MAX_TABLES_TOTAL_BYTES } from '../knowledge/tables/tables.types';
import { utcMonthStart } from './utc-month-start';

/** The limits every team has, read from the knowledge code's own constants. */
const BASE_LIMITS: BaseLimits = {
  sitemapPages: MAX_SITEMAP_PAGES,
  filesPerUpload: MAX_FILES_PER_UPLOAD,
  fileBytes: MAX_DOCUMENT_BYTES,
  pdfPages: MAX_PDF_PAGES,
  tableFiles: MAX_TABLE_FILES,
  tablesBytes: MAX_TABLES_TOTAL_BYTES,
};

/**
 * Answers "which plan is this team on, with which limits, and how much has it used" for every
 * free-plan check and for `GET /api/v1/plan`. Every number comes from `.env` and the team's real
 * rows, never from the web app.
 */
export class FreePlanService {
  constructor(private readonly repo: FreePlanRepository) {}

  /**
   * The team's plan, the server's limits and the team's usage.
   *
   * @param teamId - The team.
   * @param now - The current time; only tests pass it.
   * @returns `plan: 'none'` with null limits when the server provides no free models; otherwise
   *   `own_key` when the team has a verified connection of its own, else `free`. Usage, the
   *   agents left on the provided chat model and the limits every team has are returned either way.
   */
  async status(teamId: string, now: Date = new Date()): Promise<PlanStatus> {
    const config = loadFreePlanConfig();
    const [answersThisMonth, content, ownConnection, freeAgents, basesOnFreeModel] = await Promise.all([
      this.repo.countFreeAnswersSince(teamId, utcMonthStart(now)),
      this.repo.countContent(teamId),
      this.repo.findOwnVerifiedConnection(teamId),
      this.repo.findAgentIdsOnFreeModel(teamId),
      this.repo.countBasesOnFreeModel(teamId),
    ]);
    return {
      plan: config === null ? 'none' : ownConnection ? 'own_key' : 'free',
      limits: config?.limits ?? null,
      usage: { answersThisMonth, ...content },
      ownConnection,
      agentsOnFreeModel: freeAgents.length,
      basesOnFreeModel,
      baseLimits: BASE_LIMITS,
    };
  }

  /**
   * Whether the team-wide free-plan rules apply: the spreadsheet limits and the locks on features
   * that need a key of the team's own. Page and document limits follow each base's model instead.
   *
   * @param teamId - The team.
   * @returns True when the server provides free models and the team has no verified connection
   *   of its own (a saved but untested key does not count).
   */
  async isFree(teamId: string): Promise<boolean> {
    if (loadFreePlanConfig() === null) return false;
    return (await this.repo.findOwnVerifiedConnection(teamId)) === null;
  }

  /**
   * Refuses a managed-model run when the team has used its answers for this UTC month.
   *
   * Counts run rows and takes no lock, so runs that start together can each pass at
   * `limit - 1`: the month ends at most one answer per concurrent run over, and every later run
   * is refused. That overshoot is accepted; a lock would cost every run a round trip.
   *
   * @param teamId - The team.
   * @param now - The current time; only tests pass it.
   * @throws {FreePlanAnswerLimitError} 429 `FREE_PLAN_ANSWER_LIMIT` when the count has reached
   *   the limit (a limit of `0` always refuses). Never throws when the limit is `unlimited` or
   *   the server provides no free models (the gateway refuses those calls itself).
   */
  async assertAnswerAvailable(teamId: string, now: Date = new Date()): Promise<void> {
    const limit = loadFreePlanConfig()?.limits.answersPerMonth;
    if (limit === null || limit === undefined) return;
    if ((await this.repo.countFreeAnswersSince(teamId, utcMonthStart(now))) >= limit) {
      throw new FreePlanAnswerLimitError(limit);
    }
  }
}
