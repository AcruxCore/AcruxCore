import { TraceQueryRepository } from './query.repository';
import { NotFoundError } from '../../shared/errors';
import { buildSpanTree } from './span-tree';
import { annotateRetrieval } from './retrieval';
import { VersionsService } from '../../prompts/versions';
import { FeedbackService, FeedbackRepository } from '../feedback';
import { EvalRuleRepository } from '../../evaluations/online';
import { toTraceFilters } from '../filters';
import type {
  TraceListQuery,
  TraceListResponse,
  TraceDetail,
  TraceSummary,
  PromptVersionTracesQuery,
  EvalScoreDto,
} from './query.types';

const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000;

/** Business logic for the trace query surface. Read-only, team-scoped. */
export class TraceQueryService {
  private readonly versions = new VersionsService();
  private readonly feedbackService = new FeedbackService(new FeedbackRepository());
  private readonly evalRuleRepo = new EvalRuleRepository();

  constructor(private readonly repo: TraceQueryRepository) {}

  /**
   * Lists traces for a team. Defaults the window to the last 30 days when
   * `from`/`to` are omitted; maps snake_case query params to the repository's
   * camelCase filter shape.
   *
   * @param teamId - Team scope.
   * @param query - Validated list query.
   * @returns Paginated envelope { data, total, totalCapped, page, limit }.
   */
  async listTraces(teamId: string, query: TraceListQuery): Promise<TraceListResponse> {
    const to = query.to ?? new Date();
    const from = query.from ?? new Date(to.getTime() - THIRTY_DAYS_MS);

    const { data, total, totalCapped } = await this.repo.listTraces(teamId, {
      ...toTraceFilters({ ...query, from, to }),
      page: query.page,
      limit: query.limit,
    });

    return { data, total, totalCapped, page: query.page, limit: query.limit };
  }

  /**
   * Assembles the full trace detail: the trace header, its spans built into a
   * parent/child tree (with captured payloads inlined where present), the
   * trace's user feedback (newest-first), and its online-eval rule scores
   * (newest-first).
   *
   * @param teamId - Team scope.
   * @param traceId - The trace's stored id, or the id its caller chose for it.
   * @returns The trace summary, its span tree, its feedback list, and its eval scores.
   * @throws {NotFoundError} If the trace is not in this team.
   */
  async getTrace(teamId: string, traceId: string): Promise<TraceDetail> {
    const result = await this.repo.getTrace(teamId, traceId);
    if (!result) throw new NotFoundError('Trace not found');

    const { trace, spans, payloads, toolSets } = result;
    const summary: TraceSummary = {
      id: trace.id,
      name: trace.name,
      sessionId: trace.sessionId,
      userId: trace.userId,
      status: trace.status,
      startedAt: trace.startedAt.toISOString(),
      endedAt: trace.endedAt ? trace.endedAt.toISOString() : null,
      spanCount: trace.spanCount,
      totalCostUsd: trace.totalCostUsd === null ? null : Number(trace.totalCostUsd),
      totalTokens: trace.totalTokens,
      tags: trace.tags,
      metadata: trace.metadata as Record<string, unknown>,
    };

    // T6: surface user feedback inside the trace detail (additive). The trace
    // was already resolved for this team above, so this is a harmless extra
    // read; FeedbackService.list re-checks team scope and returns [] when empty.
    const feedback = await this.feedbackService.list(teamId, trace.id);

    // Online eval: surface this trace's rule scores the same way (additive).
    // Mapped to a camelCase DTO here rather than leaking the Prisma include shape.
    const scoreRows = await this.evalRuleRepo.findByTraceId(trace.id, teamId);
    const evalScores: EvalScoreDto[] = scoreRows.map((row) => ({
      id: row.id,
      ruleId: row.ruleId,
      ruleName: row.rule.name,
      score: row.score,
      passed: row.passed,
      reason: row.reason,
      judgeTraceId: row.judgeTraceId,
      createdAt: row.createdAt.toISOString(),
    }));

    // Search steps get a readable view (query, documents, repeats) on read, so old traces
    // get it too and the UI and MCP agree on what a search is (issue #870).
    const tree = buildSpanTree(spans, payloads);
    annotateRetrieval(tree);

    return { trace: summary, spans: tree, toolSets, feedback, evalScores };
  }

  /**
   * Reverse lineage: lists traces whose spans used a prompt's specific version.
   * Resolves the version via Phase 1's team-scoped `VersionsService.getVersion`
   * (which throws NotFoundError if the prompt or version isn't in the team — this
   * is the 404 path), then queries spans by the resolved prompt_versions id.
   *
   * @param teamId - Team scope.
   * @param promptId - Prompt UUID from the path.
   * @param versionNumber - 1-based version number from the path.
   * @param query - Validated pagination.
   * @returns Paginated envelope { data, total, totalCapped, page, limit }.
   * @throws {NotFoundError} If the prompt or version is not in this team.
   */
  async tracesForPromptVersion(
    teamId: string,
    promptId: string,
    versionNumber: number,
    query: PromptVersionTracesQuery,
  ): Promise<TraceListResponse> {
    const version = await this.versions.getVersion(promptId, teamId, versionNumber);
    const { data, total, totalCapped } = await this.repo.tracesForPromptVersion(
      teamId,
      version.id,
      query.page,
      query.limit,
    );
    return { data, total, totalCapped, page: query.page, limit: query.limit };
  }
}
