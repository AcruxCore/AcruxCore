import { Prisma, type AgentConversation, type AgentRun } from '@prisma/client';
import prisma from '../../shared/db/client';
import type { ChatMessage } from '../../gateway/providers/types';
import { HandoversRepository } from '../../live-chat/handovers/handovers.repository';
import { firstName } from '../../live-chat/member-name';
import { teamLine } from '../../live-chat/team-lines';

/**
 * Most runs `historyFor` looks at. Far more than a replay budget can hold, so it only
 * stops a conversation of thousands of tiny turns from sizing every one of them.
 */
const HISTORY_RUN_LIMIT = 200;

/** Most live chat lines `historyFor` loads; the byte cap makes the exact cut. */
const HISTORY_LIVE_LIMIT = 500;

/** The only file that queries `agent_runs` and `agent_conversations`. */
export class AgentRunsRepository {
  constructor(private readonly handovers = new HandoversRepository()) {}

  /** @returns The new run, `running`. */
  async createRun(data: Prisma.AgentRunUncheckedCreateInput): Promise<AgentRun> {
    return prisma.agentRun.create({ data });
  }

  /** Writes a run's final state. */
  async finishRun(id: string, data: Prisma.AgentRunUncheckedUpdateInput): Promise<AgentRun> {
    return prisma.agentRun.update({ where: { id }, data });
  }

  /**
   * Fails every run still `running` that started before `cutoff`, across all teams: the
   * process running it died (a deploy, a crash), so nothing else will ever finish it.
   *
   * @param cutoff - Runs that started earlier are stale.
   * @param endedAt - Written as the end time.
   * @param error - Written as the run's error.
   * @returns How many runs were failed.
   */
  async failStaleRuns(cutoff: Date, endedAt: Date, error: { code: string; message: string }): Promise<number> {
    const { count } = await prisma.agentRun.updateMany({
      where: { status: 'running', startedAt: { lt: cutoff } },
      data: { status: 'failed', endedAt, error },
    });
    return count;
  }

  /** @returns The run, or null when absent or not this agent's in this team. */
  async findRun(teamId: string, agentId: string, id: string): Promise<AgentRun | null> {
    return prisma.agentRun.findFirst({ where: { id, teamId, agentId } });
  }

  /** @returns One page of the agent's runs, newest first, and the total. */
  async listRuns(teamId: string, agentId: string, page: number, limit: number): Promise<{ rows: AgentRun[]; total: number }> {
    const where = { teamId, agentId };
    const [rows, total] = await prisma.$transaction([
      prisma.agentRun.findMany({ where, orderBy: { startedAt: 'desc' }, skip: (page - 1) * limit, take: limit }),
      prisma.agentRun.count({ where }),
    ]);
    return { rows, total };
  }

  /**
   * The messages a conversation's next turn may replay: those of its earlier `succeeded`
   * and `max_steps` runs (failed runs can end mid tool round), oldest first, bounded in SQL
   * so a long-lived conversation never loads its whole past into the API.
   *
   * Walking runs newest first, a run is returned whole while all newer runs together with
   * it fit `maxBytes`, and as its user message plus final answer (no tool rounds) once they
   * do not; runs stop once the newer runs' short forms alone fill `maxBytes`, and at most
   * {@link HISTORY_RUN_LIMIT} runs are considered. Sizes are measured on the stored jsonb
   * text, which runs a little larger than `JSON.stringify`, so the bound errs on the safe
   * side. The result is about `2 * maxBytes` at most; `capConversationHistory` makes the
   * exact cut.
   *
   * The conversation's live chat lines are interleaved by time (a run's messages sit at its
   * `started_at`, a line at its `created_at`): a visitor line is a `user` turn, a teammate line an
   * `assistant` turn written `[<FirstName> from the team]: …`, and a `timed_out` event an
   * `assistant` turn with the text the visitor saw. Other events are left out.
   *
   * @param conversationId - The conversation.
   * @param maxBytes - The replay budget the caller will cap the result to.
   * @returns The messages, oldest first.
   */
  async historyFor(conversationId: string, maxBytes: number): Promise<ChatMessage[]> {
    const [rows, live] = await Promise.all([this.runRows(conversationId, maxBytes), this.handovers.replayLines(conversationId, HISTORY_LIVE_LIMIT)]);
    const items: Array<{ at: number; messages: ChatMessage[] }> = [
      ...rows.map((r) => ({ at: r.started_at.getTime(), messages: r.messages as ChatMessage[] })),
      ...live.map((l): { at: number; messages: ChatMessage[] } => ({
        at: l.createdAt.getTime(),
        messages: [
          l.kind === 'visitor'
            ? { role: 'user', content: l.content }
            : { role: 'assistant', content: l.kind === 'member' ? teamLine(firstName(l.userDisplayName), l.content) : l.content },
        ],
      })),
    ];
    // Array#sort is stable, so equal times keep runs before live lines.
    return items.sort((x, y) => x.at - y.at).flatMap((i) => i.messages);
  }

  private async runRows(conversationId: string, maxBytes: number): Promise<Array<{ started_at: Date; messages: unknown }>> {
    return prisma.$queryRaw<Array<{ started_at: Date; messages: unknown }>>(Prisma.sql`
      WITH recent AS (
        SELECT id, started_at, CASE WHEN jsonb_typeof(messages) = 'array' THEN messages ELSE '[]'::jsonb END AS messages
        FROM agent_runs
        WHERE conversation_id = ${conversationId}::uuid AND status IN ('succeeded', 'max_steps')
        ORDER BY started_at DESC, id DESC
        LIMIT ${HISTORY_RUN_LIMIT}
      ), sized AS (
        SELECT r.id, r.started_at, r.messages, s.short,
               octet_length(r.messages::text) AS full_bytes,
               octet_length(s.short::text) AS short_bytes
        FROM recent r
        CROSS JOIN LATERAL (
          -- The user message and the final answer: what capConversationHistory keeps of a
          -- turn that is too big to replay whole. Never a tool message or a tool call.
          SELECT coalesce(jsonb_agg(e ORDER BY i), '[]'::jsonb) AS short
          FROM jsonb_array_elements(r.messages) WITH ORDINALITY AS t(e, i)
          WHERE e->>'role' = 'user'
             OR (i = jsonb_array_length(r.messages)
                 AND e->>'role' = 'assistant'
                 AND coalesce(e->'tool_calls', '[]'::jsonb) IN ('[]'::jsonb, 'null'::jsonb))
        ) s
      ), ranked AS (
        SELECT started_at, id, messages, short, full_bytes,
               coalesce(sum(full_bytes) OVER newer, 0) AS newer_full,
               coalesce(sum(short_bytes) OVER newer, 0) AS newer_short
        FROM sized
        WINDOW newer AS (ORDER BY started_at DESC, id DESC ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING)
      )
      SELECT started_at, CASE WHEN newer_full + full_bytes <= ${maxBytes} THEN messages ELSE short END AS messages
      FROM ranked
      WHERE newer_short < ${maxBytes}
      ORDER BY started_at ASC, id ASC
    `);
  }

  /** @returns The new conversation. */
  async createConversation(data: Prisma.AgentConversationUncheckedCreateInput): Promise<AgentConversation> {
    return prisma.agentConversation.create({ data });
  }

  /** @returns The active conversation, or null when absent, deleted or not this agent's. */
  async findConversation(teamId: string, agentId: string, id: string): Promise<AgentConversation | null> {
    return prisma.agentConversation.findFirst({ where: { id, teamId, agentId, deletedAt: null } });
  }

  /**
   * @returns The agent's active conversations, most recently used first, each with whether any
   *   handover row exists for it (read in the same query, not one per conversation).
   */
  async listConversations(teamId: string, agentId: string): Promise<Array<AgentConversation & { hasLiveChat: boolean }>> {
    const rows = await prisma.agentConversation.findMany({
      where: { teamId, agentId, deletedAt: null },
      orderBy: { updatedAt: 'desc' },
      take: 200,
      include: { handovers: { select: { id: true }, take: 1 } },
    });
    return rows.map(({ handovers, ...conv }) => ({ ...conv, hasLiveChat: handovers.length > 0 }));
  }

  /** @returns Whether any handover row exists for the conversation. */
  async hasHandover(conversationId: string): Promise<boolean> {
    return (await prisma.agentHandover.count({ where: { conversationId }, take: 1 })) > 0;
  }

  /** @returns The assigned teammate of a conversation (display name, else email), or null. */
  async assigneeOf(assignedUserId: string | null): Promise<{ id: string; name: string } | null> {
    if (!assignedUserId) return null;
    const u = await prisma.user.findUnique({ where: { id: assignedUserId }, select: { id: true, displayName: true, email: true } });
    return u ? { id: u.id, name: u.displayName?.trim() || u.email } : null;
  }

  /** @returns The conversation's runs, oldest first. */
  async runsOfConversation(conversationId: string): Promise<AgentRun[]> {
    return prisma.agentRun.findMany({ where: { conversationId }, orderBy: { startedAt: 'asc' } });
  }

  /** Marks a conversation as just used, so it sorts first. */
  async touchConversation(id: string): Promise<void> {
    await prisma.agentConversation.update({ where: { id }, data: { updatedAt: new Date() } });
  }

  /** Soft-deletes a conversation; its runs stay in the run history. */
  async softDeleteConversation(id: string): Promise<void> {
    await prisma.agentConversation.update({ where: { id }, data: { deletedAt: new Date() } });
  }
}
