import { Prisma } from '@prisma/client';
import prisma from '../../shared/db/client';
import { LockNamespace, lockTeamName } from '../../shared/db/advisory-lock';
import { samePhone } from './lead-contact';
import type { LeadCursor } from './lead-cursor';
import { MAX_LEADS_PER_SCOPE, type LeadRow, type LeadStatus } from './leads.types';

/** What a `capture_lead` call asks to store. */
export interface LeadWrite {
  teamId: string;
  agentId: string;
  conversationId: string | null;
  runId: string;
  traceId: string;
  email: string | null;
  phone: string | null;
  name: string | null;
  topic: string;
  handoff: boolean;
  details: Record<string, string>;
}

/** The outcome of {@link LeadsRepository.save}. */
export type LeadSaveOutcome =
  | { kind: 'created'; lead: LeadRow }
  | { kind: 'updated'; lead: LeadRow }
  | { kind: 'limit' }
  | { kind: 'agent_gone' };

const include = { conversation: { select: { visitorHash: true } } } as const;

/** The only file that queries `agent_leads`. */
export class LeadsRepository {
  /**
   * Saves a lead under a lock on its scope (the conversation, or the run when there is
   * none), so two tool calls in parallel never both pass the duplicate and limit checks.
   *
   * A lead already in the scope whose email or phone matches is updated: a missing email or
   * phone is filled, `name`, `topic` and given custom values are replaced, and `handoff`
   * stays true once true. Otherwise a new lead is created, unless the scope already holds
   * {@link MAX_LEADS_PER_SCOPE}. Phones match by {@link samePhone}, so one number typed with
   * and without a country code stays one lead.
   *
   * The agent row is share-locked first and must not be deleted. `softDelete` sets
   * `deleted_at` before it deletes leads, so a save either finishes before the deletion and
   * its lead is deleted with the rest, or waits and is refused: a run still going when its
   * agent is deleted cannot leave a lead behind.
   *
   * @param data - The checked, normalised values.
   * @returns Whether a lead was created or updated, that the scope is full, or that the agent
   *   was deleted.
   */
  async save(data: LeadWrite): Promise<LeadSaveOutcome> {
    const scope: Prisma.AgentLeadWhereInput = data.conversationId
      ? { conversationId: data.conversationId }
      : { runId: data.runId, conversationId: null };
    return prisma.$transaction(async (tx) => {
      const agent = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
        SELECT id FROM agents WHERE id = ${data.agentId}::uuid AND team_id = ${data.teamId}::uuid AND deleted_at IS NULL FOR SHARE`);
      if (agent.length === 0) return { kind: 'agent_gone' };
      await lockTeamName(tx, LockNamespace.LeadScope, data.teamId, data.conversationId ?? data.runId);
      const existing = await tx.agentLead.findMany({ where: { teamId: data.teamId, ...scope }, orderBy: { createdAt: 'asc' } });
      const match = existing.find(
        (l) => (data.email !== null && l.email === data.email) || (data.phone !== null && l.phone !== null && samePhone(l.phone, data.phone)),
      );
      if (match) {
        const lead = await tx.agentLead.update({
          where: { id: match.id },
          data: {
            email: match.email ?? data.email,
            phone: match.phone ?? data.phone,
            name: data.name ?? match.name,
            topic: data.topic,
            handoff: match.handoff || data.handoff,
            details: { ...((match.details ?? {}) as Record<string, string>), ...data.details },
            runId: data.runId,
            traceId: data.traceId,
          },
          include,
        });
        return { kind: 'updated', lead };
      }
      if (existing.length >= MAX_LEADS_PER_SCOPE) return { kind: 'limit' };
      const lead = await tx.agentLead.create({ data, include });
      return { kind: 'created', lead };
    });
  }

  /**
   * Reads one page by keyset on `(created_at, id)`, newest first. The position is values,
   * not a row, so a lead that changed status or was deleted since the last page skips nothing.
   *
   * @param teamId - Isolation boundary.
   * @param agentId - The agent whose leads to list.
   * @param opts - Optional status filter, the position after which the page starts (from the
   *   previous page's last lead), and a page size of 1–100.
   * @returns Up to `limit` leads, newest first, and the position after the last one, or null
   *   when the page was not full (the last page).
   */
  async list(
    teamId: string,
    agentId: string,
    opts: { status?: LeadStatus; after?: LeadCursor; limit: number },
  ): Promise<{ leads: LeadRow[]; next: LeadCursor | null }> {
    const page = await prisma.$queryRaw<Array<{ id: string; micros: string }>>(Prisma.sql`
      SELECT id, (extract(epoch FROM created_at) * 1000000)::bigint::text AS micros
      FROM agent_leads
      WHERE team_id = ${teamId}::uuid AND agent_id = ${agentId}::uuid
        ${opts.status ? Prisma.sql`AND status = ${opts.status}::agent_lead_status` : Prisma.empty}
        ${opts.after
          ? Prisma.sql`AND (created_at, id) < (timestamptz 'epoch' + ${opts.after.micros}::bigint * interval '1 microsecond', ${opts.after.id}::uuid)`
          : Prisma.empty}
      ORDER BY created_at DESC, id DESC
      LIMIT ${opts.limit}`);
    const rows = new Map(
      (await prisma.agentLead.findMany({ where: { id: { in: page.map((p) => p.id) } }, include })).map((r) => [r.id, r]),
    );
    const last = page[page.length - 1];
    return {
      // A row deleted between the two reads is left out; the position still moves past it.
      leads: page.flatMap((p) => rows.get(p.id) ?? []),
      next: page.length === opts.limit && last ? { micros: last.micros, id: last.id } : null,
    };
  }

  /**
   * @param teamId - Isolation boundary.
   * @param agentId - The agent whose leads to count.
   * @returns How many of the agent's leads are still `new`, for the tab's count.
   */
  async countNew(teamId: string, agentId: string): Promise<number> {
    return prisma.agentLead.count({ where: { teamId, agentId, status: 'new' } });
  }

  /**
   * @param teamId - Isolation boundary.
   * @param agentId - The agent the lead must belong to.
   * @param id - The lead.
   * @param status - The new status.
   * @returns The updated lead, or null when it is not this agent's.
   */
  async updateStatus(teamId: string, agentId: string, id: string, status: LeadStatus): Promise<LeadRow | null> {
    const { count } = await prisma.agentLead.updateMany({ where: { id, teamId, agentId }, data: { status } });
    if (count === 0) return null;
    return prisma.agentLead.findUnique({ where: { id }, include });
  }

  /**
   * Deletes the row for good.
   *
   * @param teamId - Isolation boundary.
   * @param agentId - The agent the lead must belong to.
   * @param id - The lead.
   * @returns Whether a row of this agent's was deleted.
   */
  async delete(teamId: string, agentId: string, id: string): Promise<boolean> {
    const { count } = await prisma.agentLead.deleteMany({ where: { id, teamId, agentId } });
    return count > 0;
  }
}
