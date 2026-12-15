import { Prisma } from '@prisma/client';
import prisma from '../../shared/db/client';

/**
 * A heavy user's delete cascades to every span, payload and feedback row in one
 * transaction; Prisma's default 5 s limit rolled back a 400,000-trace delete with a 500.
 * shortcut: one transaction; batch the delete if a single user's erasure nears this timeout.
 */
const DELETE_TX = { maxWait: 15_000, timeout: 120_000 } as const;

/**
 * Data access for deleting traces. Spans, payloads, feedback and tool sets go with
 * the trace by FK cascade; dataset examples keep their row (source_trace_id SetNull).
 * Online-eval scores of a deleted trace have no FK, so they and the judge traces they
 * point at are deleted explicitly. Each method runs the delete and one audit row in a
 * single transaction.
 */
export class TraceDeleteRepository {
  /**
   * Deletes the team's traces whose `id` or `client_trace_id` is in `ids`.
   *
   * @param teamId - Isolation boundary; another team's rows are never matched.
   * @param ids - UUID strings.
   * @param audit - When set, one `trace_deleted` row is written in the same transaction.
   * @returns How many traces were deleted, not counting judge traces.
   */
  deleteByIds(teamId: string, ids: string[], audit?: { actorId: string }): Promise<number> {
    return this.run(
      teamId,
      audit,
      { count: ids.length },
      Prisma.sql`(id = ANY(${ids}::uuid[]) OR client_trace_id = ANY(${ids}::uuid[]))`,
    );
  }

  /**
   * Deletes every trace the team holds for one end user.
   *
   * @param teamId - Isolation boundary.
   * @param userId - The end-user id stored on `traces.user_id`. It is not written to the
   *   audit row, so the erased user's id does not outlive the erasure.
   * @param audit - As for {@link deleteByIds}.
   * @returns How many traces were deleted, not counting judge traces.
   */
  deleteByUser(teamId: string, userId: string, audit?: { actorId: string }): Promise<number> {
    return this.run(teamId, audit, { byUser: true }, Prisma.sql`user_id = ${userId}`);
  }

  private run(
    teamId: string,
    audit: { actorId: string } | undefined,
    scope: Record<string, unknown>,
    match: Prisma.Sql,
  ): Promise<number> {
    return prisma.$transaction(async (tx) => {
      // The scores quote the trace's input and output, and their judge traces hold it whole.
      await tx.$executeRaw`
        WITH scores AS (
          DELETE FROM eval_rule_scores
          WHERE team_id = ${teamId}::uuid
            AND trace_id IN (SELECT id FROM traces WHERE team_id = ${teamId}::uuid AND ${match})
          RETURNING judge_trace_id
        )
        DELETE FROM traces
        WHERE team_id = ${teamId}::uuid AND id IN (SELECT judge_trace_id FROM scores)`;
      const count = await tx.$executeRaw`DELETE FROM traces WHERE team_id = ${teamId}::uuid AND ${match}`;
      if (audit) {
        await tx.auditLog.create({
          data: {
            teamId,
            actorId: audit.actorId,
            event: 'trace_deleted',
            metadata: { ...scope, deleted: count },
          },
        });
      }
      return count;
    }, DELETE_TX);
  }
}
