import {
  Prisma,
  type AgentConversationMessage,
  type AgentHandover,
  type agent_conversation_message_kind,
  type agent_handover_outcome,
} from '@prisma/client';
import prisma from '../../shared/db/client';
import { LockNamespace, lockTeamName } from '../../shared/db/advisory-lock';
import { PresenceRepository } from '../presence/presence.repository';
import type { LiveChatMode } from '../live-chat.types';
import type { ChatCursor } from './chat-cursor';
import { MISSED_WINDOW_DAYS, type ChatView } from './handovers.types';

/** What a `request_human` call asks to record. */
export interface HandoverRequestWrite {
  teamId: string;
  agentId: string;
  conversationId: string;
  runId: string;
  /** Already cut to length. */
  reason: string;
  /** The `no_one_available` event's text, stored for the record if nobody is Available. */
  noOneFreeContent: string;
}

/** The outcome of {@link HandoversRepository.request}. */
export type HandoverRequestOutcome =
  /** The conversation already had an open or taken handover; nothing was written. */
  | { kind: 'existing'; handover: AgentHandover }
  /** A new `open` handover; the conversation is now `waiting`. */
  | { kind: 'opened'; handover: AgentHandover }
  /** Nobody was Available: an `ended/no_one_available` handover and its event row. */
  | { kind: 'no_one_available'; handover: AgentHandover }
  /** The agent was deleted or had live chat switched off, or the conversation was deleted. */
  | { kind: 'unavailable' };

/** A handover that {@link HandoversRepository.endActive} ended. */
export interface EndedHandover {
  handoverId: string;
  conversationId: string;
  /** The event row added to the conversation; null when the ending shows the visitor nothing. */
  event: AgentConversationMessage | null;
}

/** An open handover the sweep may end: what it needs to decide, and to word the event. */
export interface SweepOpenCandidate {
  handoverId: string;
  teamId: string;
  conversationId: string;
  requestedAt: Date;
  /**
   * The run whose `request_human` call opened the chat: `running` while it still writes the reply,
   * and when it ended. Null when that run row is gone.
   */
  run: { running: boolean; endedAt: Date | null } | null;
  waitSeconds: number;
  leadCapture: boolean;
  /** The agent's `lead_settings` JSON as stored; parse before use. */
  leadSettings: unknown;
}

/** A taken handover the sweep may close for being idle. */
export interface SweepIdleCandidate {
  handoverId: string;
  teamId: string;
  conversationId: string;
}

/** What {@link HandoversRepository.endSwept} asks to record. */
export interface SweepEndWrite {
  teamId: string;
  handoverId: string;
  conversationId: string;
  outcome: agent_handover_outcome;
  /** The event row to add, or null for an ending the visitor sees nothing of. */
  event: { name: string; content: string } | null;
  /**
   * What must still be true under the lock: an `open` handover with this exact `requestedAt`
   * (a return to the queue changes it), or a `taken` one still idle since `idleBefore`.
   */
  guard: { status: 'open'; requestedAt: Date } | { status: 'taken'; idleBefore: Date };
}

/** What {@link HandoversRepository.take} asks to record. */
export interface TakeWrite {
  teamId: string;
  /** The teammate taking the chat. */
  userId: string;
  handoverId: string;
  /** The `member_joined` event's text, built from the taker's name. */
  joinedContent: string;
}

/** The outcome of {@link HandoversRepository.take}. */
export type TakeOutcome =
  /** No such handover in this team. */
  | { kind: 'not_found' }
  /** The caller is not Available, so may not take a chat. */
  | { kind: 'not_available' }
  /** Someone Available has it; `takerDisplayName` is theirs. */
  | { kind: 'already_taken'; takerId: string; takerDisplayName: string | null }
  /** The handover has ended; there is nothing to take. */
  | { kind: 'ended' }
  /** The caller has it now: the handover, its conversation and the `member_joined` row. */
  | { kind: 'taken'; handover: AgentHandover; event: AgentConversationMessage };

/** The outcome of {@link HandoversRepository.postMemberMessage}. */
export type MemberMessageOutcome =
  | { kind: 'not_found' }
  /** The handover is not taken, or taken by someone else. */
  | { kind: 'not_yours' }
  | { kind: 'stored'; message: AgentConversationMessage };

/** The outcome of {@link HandoversRepository.returnToQueue}. */
export type ReturnOutcome =
  | { kind: 'not_found' }
  | { kind: 'ended' }
  /** The handover is waiting, or taken by someone else. */
  | { kind: 'not_yours' }
  /** Back in the queue: the handover, its `member_left` row and the agent's name for the card. */
  | { kind: 'returned'; handover: AgentHandover; event: AgentConversationMessage; agentName: string };

/** The outcome of {@link HandoversRepository.close}. */
export type CloseOutcome =
  | { kind: 'not_found' }
  | { kind: 'ended' }
  /** The handover is waiting, or taken by an Available teammate other than the caller. */
  | { kind: 'not_yours' }
  | { kind: 'closed'; handover: AgentHandover; event: AgentConversationMessage };

/** One row of a Live chat list, before presence and visitor state are added. */
export interface ChatListRow {
  handoverId: string;
  conversationId: string;
  agentId: string;
  agentName: string;
  status: string;
  outcome: string | null;
  reason: string;
  requestedAt: Date;
  takenAt: Date | null;
  /** The assignee; `name` is their display name, else their email. */
  assignee: { id: string; name: string } | null;
  lastVisitorMessage: string | null;
  unread: number;
}

/** One stored live line as a reader needs it: the row plus the teammate's display name. */
export interface LiveLine {
  id: string;
  kind: agent_conversation_message_kind;
  content: string;
  /** For `event` rows: what happened (`member_joined`, …). */
  event: string | null;
  /** Display name of the row's teammate (`member` rows and some events); null when none. */
  userDisplayName: string | null;
  /** Email of the row's teammate; only the dashboard, never a visitor, may show it. */
  userEmail: string | null;
  createdAt: Date;
}

/** A conversation's live chat state. */
export interface LiveState {
  mode: LiveChatMode;
  /** The assignee's display name, when the conversation is in `human` mode and has one. */
  assignee: { displayName: string | null } | null;
  /** When the open handover's current wait started, in `waiting` mode; null otherwise. */
  waitingSince: Date | null;
}

/** Statuses the partial unique index `uniq_agent_handovers_active` allows once per conversation. */
const ACTIVE: Prisma.AgentHandoverWhereInput['status'] = { in: ['open', 'taken'] };

/**
 * @param err - Anything a transaction threw.
 * @returns Whether it is a unique violation (Prisma P2002, or Postgres 23505 from raw SQL).
 */
function isUniqueViolation(err: unknown): boolean {
  if (err instanceof Prisma.PrismaClientKnownRequestError) {
    if (err.code === 'P2002') return true;
    if (err.code === 'P2010' && (err.meta as { code?: string } | undefined)?.code === '23505') return true;
  }
  return false;
}

/**
 * SQL for a conversation's newest live visitor message, else the visitor's message of its newest
 * run that had one.
 *
 * @param conversationId - SQL for the conversation id (a column or a bound value).
 * @returns A scalar subquery yielding text or NULL.
 */
function lastVisitorMessageSql(conversationId: Prisma.Sql): Prisma.Sql {
  return Prisma.sql`COALESCE(
    (SELECT v.content FROM agent_conversation_messages v
      WHERE v.conversation_id = ${conversationId} AND v.kind = 'visitor'
      ORDER BY v.created_at DESC, v.id DESC LIMIT 1),
    (SELECT r.input->>'message' FROM agent_runs r
      WHERE r.conversation_id = ${conversationId} AND r.input->>'message' IS NOT NULL
      ORDER BY r.started_at DESC, r.id DESC LIMIT 1))`;
}

/** Per view: the sort column and its direction. Columns are constants, never input. */
const VIEW_ORDER: Record<ChatView, { column: Prisma.Sql; asc: boolean }> = {
  waiting: { column: Prisma.raw('h.requested_at'), asc: true },
  mine: { column: Prisma.raw('h.taken_at'), asc: false },
  others: { column: Prisma.raw('h.taken_at'), asc: false },
  missed: { column: Prisma.raw('h.requested_at'), asc: false },
};

/**
 * The only file that writes `agent_handovers` and `agent_conversation_messages`, the only one
 * that reads the messages, and the only one that changes `agent_conversations.mode` and
 * `assigned_user_id`. `AgentRunsRepository` also reads `agent_handovers` for the conversation
 * list and read (`hasHandover`, the `listConversations` include) and looks up the assignee
 * (`assigneeOf`).
 */
export class HandoversRepository {
  constructor(private readonly presence = new PresenceRepository()) {}

  /**
   * Records one `request_human` call, in one transaction under the conversation's live chat
   * advisory lock (taken first, so two calls on one conversation queue instead of deadlocking).
   *
   * The agent row is share-locked and must be active with live chat on, and the conversation
   * row locked and not deleted. Switching live chat off, deleting the agent and deleting the
   * conversation all update those rows before ending handovers, so a call either commits first
   * (and its handover is then ended with the rest) or waits and sees `unavailable`.
   *
   * The partial unique index is the backstop if two writers ever race past the lock: the loser's
   * unique violation is read back as the winner's handover.
   *
   * @param data - The call's scope, reason and missed-chat text.
   * @param now - Clock reading for `requested_at` and the Available windows.
   * @returns What happened; see {@link HandoverRequestOutcome}.
   * @throws Any database failure other than the unique violation above.
   */
  async request(data: HandoverRequestWrite, now: Date): Promise<HandoverRequestOutcome> {
    try {
      return await prisma.$transaction(async (tx): Promise<HandoverRequestOutcome> => {
        await lockTeamName(tx, LockNamespace.LiveChat, data.teamId, data.conversationId);
        const agent = await tx.$queryRaw<Array<{ live_chat: boolean }>>(Prisma.sql`
          SELECT live_chat FROM agents
          WHERE id = ${data.agentId}::uuid AND team_id = ${data.teamId}::uuid AND deleted_at IS NULL
          FOR SHARE`);
        if (!agent[0]?.live_chat) return { kind: 'unavailable' };
        const conv = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
          SELECT id FROM agent_conversations
          WHERE id = ${data.conversationId}::uuid AND team_id = ${data.teamId}::uuid
            AND agent_id = ${data.agentId}::uuid AND deleted_at IS NULL
          FOR UPDATE`);
        if (conv.length === 0) return { kind: 'unavailable' };

        const active = await tx.agentHandover.findFirst({ where: { conversationId: data.conversationId, status: ACTIVE } });
        if (active) return { kind: 'existing', handover: active };

        const base = {
          teamId: data.teamId,
          agentId: data.agentId,
          conversationId: data.conversationId,
          runId: data.runId,
          reason: data.reason,
          requestedAt: now,
        };
        if ((await this.presence.availableUserIds(data.teamId, now, tx)).length === 0) {
          const handover = await tx.agentHandover.create({
            data: { ...base, status: 'ended', outcome: 'no_one_available', endedAt: now },
          });
          await tx.agentConversationMessage.create({
            data: {
              teamId: data.teamId,
              conversationId: data.conversationId,
              handoverId: handover.id,
              kind: 'event',
              event: 'no_one_available',
              content: data.noOneFreeContent,
              createdAt: now,
            },
          });
          return { kind: 'no_one_available', handover };
        }

        const handover = await tx.agentHandover.create({ data: { ...base, status: 'open' } });
        await tx.agentConversation.update({ where: { id: data.conversationId }, data: { mode: 'waiting', assignedUserId: null } });
        return { kind: 'opened', handover };
      });
    } catch (err) {
      if (!isUniqueViolation(err)) throw err;
      const active = await prisma.agentHandover.findFirst({ where: { conversationId: data.conversationId, status: ACTIVE } });
      if (!active) throw err;
      return { kind: 'existing', handover: active };
    }
  }

  /**
   * Ends every open or taken handover in scope: the handover becomes `ended` with `outcome`, its
   * conversation goes back to `agent` with no assignee, and an `ended` event row with `content`
   * is added. Rows are kept. Each conversation is changed under its live chat advisory lock, in
   * id order, and a handover something else ended meanwhile is skipped.
   *
   * @param scope - A whole agent, or one conversation; always within `teamId`.
   * @param outcome - Why they ended.
   * @param content - The visitor-facing text of the event row.
   * @param now - Clock reading for `ended_at` and the event.
   * @returns The handovers this call ended, with their event rows, so the caller can publish.
   */
  async endActive(
    scope: { teamId: string; agentId: string } | { teamId: string; conversationId: string },
    outcome: agent_handover_outcome,
    content: string,
    now: Date,
  ): Promise<EndedHandover[]> {
    return prisma.$transaction(async (tx) => {
      const found = await tx.agentHandover.findMany({
        where: { ...scope, status: ACTIVE },
        select: { id: true, conversationId: true },
        orderBy: { conversationId: 'asc' },
      });
      const ended: EndedHandover[] = [];
      for (const h of found) {
        await lockTeamName(tx, LockNamespace.LiveChat, scope.teamId, h.conversationId);
        const res = await tx.agentHandover.updateMany({
          where: { id: h.id, status: ACTIVE },
          data: { status: 'ended', outcome, endedAt: now },
        });
        if (res.count === 0) continue;
        await tx.agentConversation.update({ where: { id: h.conversationId }, data: { mode: 'agent', assignedUserId: null } });
        const event = await tx.agentConversationMessage.create({
          data: {
            teamId: scope.teamId,
            conversationId: h.conversationId,
            handoverId: h.id,
            kind: 'event',
            event: 'ended',
            content,
            createdAt: now,
          },
        });
        ended.push({ handoverId: h.id, conversationId: h.conversationId, event });
      }
      return ended;
    });
  }

  /**
   * Open handovers requested at or before `requestedBefore`: the sweep's candidates for
   * `timed_out` and `visitor_left`. Agents are soft-deleted, and deleting one ends its open
   * and taken handovers right after (`HandoversService.endAllForAgent`); the rows are kept.
   *
   * @param requestedBefore - Upper bound (inclusive) for `requested_at`.
   * @returns Oldest request first.
   */
  async openForSweep(requestedBefore: Date): Promise<SweepOpenCandidate[]> {
    const rows = await prisma.agentHandover.findMany({
      where: { status: 'open', requestedAt: { lte: requestedBefore } },
      select: {
        id: true,
        teamId: true,
        conversationId: true,
        requestedAt: true,
        run: { select: { status: true, endedAt: true } },
        agent: { select: { liveChatWaitSeconds: true, leadCapture: true, leadSettings: true } },
      },
      orderBy: { requestedAt: 'asc' },
    });
    return rows.map((r) => ({
      handoverId: r.id,
      teamId: r.teamId,
      conversationId: r.conversationId,
      requestedAt: r.requestedAt,
      run: r.run ? { running: r.run.status === 'running', endedAt: r.run.endedAt } : null,
      waitSeconds: r.agent.liveChatWaitSeconds,
      leadCapture: r.agent.leadCapture,
      leadSettings: r.agent.leadSettings,
    }));
  }

  /**
   * Taken handovers whose chat has been quiet since before `idleBefore`. The idle clock is the
   * conversation's `last_live_message_at`, or the take time when nothing was said since.
   *
   * @param idleBefore - Quiet since before this instant.
   * @returns The candidates, oldest take first.
   */
  async idleForSweep(idleBefore: Date): Promise<SweepIdleCandidate[]> {
    const rows = await prisma.agentHandover.findMany({
      where: { status: 'taken', ...idleWhere(idleBefore) },
      select: { id: true, teamId: true, conversationId: true },
      orderBy: { takenAt: 'asc' },
    });
    return rows.map((r) => ({ handoverId: r.id, teamId: r.teamId, conversationId: r.conversationId }));
  }

  /**
   * Ends one handover for the sweep. Same transition as {@link endActive}: the conversation's
   * advisory lock first, then a conditional update, so a chat taken, returned, closed or
   * messaged since the sweep read it is skipped, and two processes sweeping at once end it once.
   *
   * @param data - The handover, its outcome, the optional event row and the guard.
   * @param now - Clock reading for `ended_at` and the event.
   * @returns The ended handover, or null when the guard no longer held.
   */
  async endSwept(data: SweepEndWrite, now: Date): Promise<EndedHandover | null> {
    return prisma.$transaction(async (tx) => {
      await lockTeamName(tx, LockNamespace.LiveChat, data.teamId, data.conversationId);
      await this.lockHandover(tx, data.handoverId);
      const where: Prisma.AgentHandoverWhereInput =
        data.guard.status === 'open'
          ? { id: data.handoverId, status: 'open', requestedAt: data.guard.requestedAt }
          : { id: data.handoverId, status: 'taken', ...idleWhere(data.guard.idleBefore) };
      const res = await tx.agentHandover.updateMany({ where, data: { status: 'ended', outcome: data.outcome, endedAt: now } });
      if (res.count === 0) return null;
      await tx.agentConversation.update({ where: { id: data.conversationId }, data: { mode: 'agent', assignedUserId: null } });
      const event = data.event
        ? await tx.agentConversationMessage.create({
            data: {
              teamId: data.teamId,
              conversationId: data.conversationId,
              handoverId: data.handoverId,
              kind: 'event',
              event: data.event.name,
              content: data.event.content,
              createdAt: now,
            },
          })
        : null;
      return { handoverId: data.handoverId, conversationId: data.conversationId, event };
    });
  }

  /**
   * Gives a teammate an `open` handover, or takes over a `taken` one whose assignee is not
   * Available. One transaction: the conversation's live chat advisory lock first, then the
   * handover row `FOR UPDATE`, then the conditional update, so two teammates clicking Take at
   * once get one winner and one `already_taken`.
   *
   * On success the handover is `taken` by the caller, the conversation is `human` and assigned
   * to them, `last_live_message_at` restarts the idle clock, and a `member_joined` event row is
   * added.
   *
   * @param data - Who takes which handover, and the event's text.
   * @param now - Clock reading for `taken_at`, the event and the Available windows.
   * @returns What happened; see {@link TakeOutcome}.
   */
  async take(data: TakeWrite, now: Date): Promise<TakeOutcome> {
    return prisma.$transaction(async (tx): Promise<TakeOutcome> => {
      const found = await tx.agentHandover.findFirst({ where: { id: data.handoverId, teamId: data.teamId }, select: { conversationId: true } });
      if (!found) return { kind: 'not_found' };
      await lockTeamName(tx, LockNamespace.LiveChat, data.teamId, found.conversationId);
      const rows = await tx.$queryRaw<Array<{ status: string; taken_by: string | null }>>(Prisma.sql`
        SELECT status::text AS status, taken_by FROM agent_handovers WHERE id = ${data.handoverId}::uuid FOR UPDATE`);
      const current = rows[0];
      if (!current) return { kind: 'not_found' };

      const available = await this.presence.availableUserIds(data.teamId, now, tx);
      if (!available.includes(data.userId)) return { kind: 'not_available' };
      if (current.status === 'ended') return { kind: 'ended' };
      // Take over only when whoever has it is not Available (stepped away, or their account is gone).
      if (current.status === 'taken' && current.taken_by !== null && available.includes(current.taken_by)) {
        const taker = await tx.user.findUnique({ where: { id: current.taken_by }, select: { displayName: true } });
        return { kind: 'already_taken', takerId: current.taken_by, takerDisplayName: taker?.displayName ?? null };
      }

      const handover = await tx.agentHandover.update({
        where: { id: data.handoverId },
        data: { status: 'taken', takenBy: data.userId, takenAt: now },
      });
      await tx.agentConversation.update({
        where: { id: found.conversationId },
        data: { mode: 'human', assignedUserId: data.userId, lastLiveMessageAt: now },
      });
      const event = await tx.agentConversationMessage.create({
        data: {
          teamId: data.teamId,
          conversationId: found.conversationId,
          handoverId: data.handoverId,
          kind: 'event',
          event: 'member_joined',
          userId: data.userId,
          content: data.joinedContent,
          createdAt: now,
        },
      });
      return { kind: 'taken', handover, event };
    });
  }

  /**
   * Stores a teammate's message in a handover they have, and restarts the idle clock. Under the
   * conversation's advisory lock and the handover row lock, so a message never lands after the
   * chat was returned or closed.
   *
   * @param data - Who writes, in which handover, and the text (validated by the caller).
   * @param now - Clock reading for the row and `last_live_message_at`.
   * @returns The stored row, or why nothing was stored.
   */
  async postMemberMessage(
    data: { teamId: string; userId: string; handoverId: string; content: string },
    now: Date,
  ): Promise<MemberMessageOutcome> {
    return prisma.$transaction(async (tx): Promise<MemberMessageOutcome> => {
      const found = await tx.agentHandover.findFirst({ where: { id: data.handoverId, teamId: data.teamId }, select: { conversationId: true } });
      if (!found) return { kind: 'not_found' };
      await lockTeamName(tx, LockNamespace.LiveChat, data.teamId, found.conversationId);
      const rows = await tx.$queryRaw<Array<{ status: string; taken_by: string | null }>>(Prisma.sql`
        SELECT status::text AS status, taken_by FROM agent_handovers WHERE id = ${data.handoverId}::uuid FOR UPDATE`);
      if (rows[0]?.status !== 'taken' || rows[0].taken_by !== data.userId) return { kind: 'not_yours' };
      const message = await tx.agentConversationMessage.create({
        data: {
          teamId: data.teamId,
          conversationId: found.conversationId,
          handoverId: data.handoverId,
          kind: 'member',
          userId: data.userId,
          content: data.content,
          createdAt: now,
        },
      });
      await tx.agentConversation.update({ where: { id: found.conversationId }, data: { lastLiveMessageAt: now } });
      return { kind: 'stored', message };
    });
  }

  /**
   * Stores a visitor's message sent while the conversation is not in `agent` mode, linked to the
   * active handover if there is one, and restarts the idle clock. Taken under the conversation's
   * advisory lock, so it is ordered with take, return and end; the mode is read again under it.
   *
   * @param data - The conversation (already checked to be the visitor's) and the text.
   * @param now - Clock reading for the row and `last_live_message_at`.
   * @returns The stored row, or null (nothing stored) when the conversation is back in `agent`
   *   mode or gone, so the caller can run the agent instead.
   */
  async addVisitorMessage(
    data: { teamId: string; conversationId: string; content: string },
    now: Date,
  ): Promise<AgentConversationMessage | null> {
    return prisma.$transaction(async (tx) => {
      await lockTeamName(tx, LockNamespace.LiveChat, data.teamId, data.conversationId);
      const conv = await tx.agentConversation.findFirst({ where: { id: data.conversationId, teamId: data.teamId }, select: { mode: true } });
      if (!conv || conv.mode === 'agent') return null;
      const active = await tx.agentHandover.findFirst({ where: { conversationId: data.conversationId, status: ACTIVE }, select: { id: true } });
      const message = await tx.agentConversationMessage.create({
        data: {
          teamId: data.teamId,
          conversationId: data.conversationId,
          handoverId: active?.id ?? null,
          kind: 'visitor',
          content: data.content,
          createdAt: now,
        },
      });
      await tx.agentConversation.updateMany({ where: { id: data.conversationId, teamId: data.teamId }, data: { lastLiveMessageAt: now } });
      return message;
    });
  }

  /**
   * The assignee hands a chat back to the queue. Same lock order as {@link take}: the
   * conversation's advisory lock, then the handover row `FOR UPDATE`.
   *
   * On success the handover is `open` again with a new `requested_at` (so the wait limit starts
   * over) and no taker, the conversation is `waiting` with no assignee, and a `member_left` event
   * row is added.
   *
   * @param data - Who returns which handover, and the event's text (built from their name).
   * @param now - Clock reading for `requested_at` and the event.
   * @returns What happened; see {@link ReturnOutcome}.
   */
  async returnToQueue(
    data: { teamId: string; userId: string; handoverId: string; leftContent: string },
    now: Date,
  ): Promise<ReturnOutcome> {
    return prisma.$transaction(async (tx): Promise<ReturnOutcome> => {
      const found = await tx.agentHandover.findFirst({ where: { id: data.handoverId, teamId: data.teamId }, select: { conversationId: true } });
      if (!found) return { kind: 'not_found' };
      await lockTeamName(tx, LockNamespace.LiveChat, data.teamId, found.conversationId);
      const current = await this.lockHandover(tx, data.handoverId);
      if (!current) return { kind: 'not_found' };
      if (current.status === 'ended') return { kind: 'ended' };
      if (current.status !== 'taken' || current.taken_by !== data.userId) return { kind: 'not_yours' };

      const handover = await tx.agentHandover.update({
        where: { id: data.handoverId },
        data: { status: 'open', requestedAt: now, takenBy: null, takenAt: null },
      });
      await tx.agentConversation.update({ where: { id: found.conversationId }, data: { mode: 'waiting', assignedUserId: null } });
      const event = await tx.agentConversationMessage.create({
        data: {
          teamId: data.teamId,
          conversationId: found.conversationId,
          handoverId: data.handoverId,
          kind: 'event',
          event: 'member_left',
          userId: data.userId,
          content: data.leftContent,
          createdAt: now,
        },
      });
      const agent = await tx.agent.findUnique({ where: { id: handover.agentId }, select: { name: true } });
      return { kind: 'returned', handover, event, agentName: agent?.name ?? '' };
    });
  }

  /**
   * Ends a taken chat and gives the conversation back to the agent. Allowed for the assignee, and
   * for any Available teammate (owner, admin or editor) when the assignee is not Available. Same
   * lock order as {@link take}.
   *
   * On success the handover is `ended/closed_by_member`, the conversation is `agent` with no
   * assignee, and a `member_left` event row is added in the assignee's name, since they are the
   * one the visitor was talking to.
   *
   * @param data - Who closes which handover; `leftContent` builds the event's text from the
   *   assignee's display name (null when they have none or their account is gone).
   * @param now - Clock reading for `ended_at`, the event and the Available windows.
   * @returns What happened; see {@link CloseOutcome}.
   */
  async close(
    data: { teamId: string; userId: string; handoverId: string; leftContent: (assigneeDisplayName: string | null) => string },
    now: Date,
  ): Promise<CloseOutcome> {
    return prisma.$transaction(async (tx): Promise<CloseOutcome> => {
      const found = await tx.agentHandover.findFirst({ where: { id: data.handoverId, teamId: data.teamId }, select: { conversationId: true } });
      if (!found) return { kind: 'not_found' };
      await lockTeamName(tx, LockNamespace.LiveChat, data.teamId, found.conversationId);
      const current = await this.lockHandover(tx, data.handoverId);
      if (!current) return { kind: 'not_found' };
      if (current.status === 'ended') return { kind: 'ended' };
      if (current.status !== 'taken') return { kind: 'not_yours' };
      if (current.taken_by !== data.userId) {
        const available = await this.presence.availableUserIds(data.teamId, now, tx);
        if (!available.includes(data.userId)) return { kind: 'not_yours' };
        if (current.taken_by !== null && available.includes(current.taken_by)) return { kind: 'not_yours' };
      }

      const assignee = current.taken_by
        ? await tx.user.findUnique({ where: { id: current.taken_by }, select: { displayName: true } })
        : null;
      const handover = await tx.agentHandover.update({
        where: { id: data.handoverId },
        data: { status: 'ended', outcome: 'closed_by_member', endedAt: now },
      });
      await tx.agentConversation.update({ where: { id: found.conversationId }, data: { mode: 'agent', assignedUserId: null } });
      const event = await tx.agentConversationMessage.create({
        data: {
          teamId: data.teamId,
          conversationId: found.conversationId,
          handoverId: data.handoverId,
          kind: 'event',
          event: 'member_left',
          userId: current.taken_by,
          content: data.leftContent(assignee?.displayName ?? null),
          createdAt: now,
        },
      });
      return { kind: 'closed', handover, event };
    });
  }

  /**
   * One page of a Live chat list, keyset-paged on the view's sort time and the handover id.
   *
   * - `waiting`: open handovers, oldest request first.
   * - `mine` / `others`: taken by the caller / by anyone else (or by a deleted account), newest
   *   take first.
   * - `missed`: ended `timed_out` or `no_one_available` within the last 30 days, newest request
   *   first.
   *
   * Handovers of a deleted agent or conversation are left out: there is nothing to open.
   *
   * @param teamId - Isolation boundary.
   * @param userId - The caller, for `mine`, `others` and the unread count.
   * @param opts - View, optional agent filter, the position after which the page starts, and a
   *   page size of 1–100.
   * @param now - Clock reading for the Missed window.
   * @returns Up to `limit` rows and the position after the last one, or null when the page was
   *   not full (the last page).
   */
  async listChats(
    teamId: string,
    userId: string,
    opts: { view: ChatView; agentId?: string; after?: ChatCursor; limit: number },
    now: Date,
  ): Promise<{ rows: ChatListRow[]; next: ChatCursor | null }> {
    const { column, asc } = VIEW_ORDER[opts.view];
    const filter = {
      waiting: Prisma.sql`h.status = 'open'`,
      mine: Prisma.sql`h.status = 'taken' AND h.taken_by = ${userId}::uuid`,
      others: Prisma.sql`h.status = 'taken' AND h.taken_by IS DISTINCT FROM ${userId}::uuid`,
      missed: Prisma.sql`h.status = 'ended' AND h.outcome IN ('timed_out', 'no_one_available')
        AND h.ended_at >= ${new Date(now.getTime() - MISSED_WINDOW_DAYS * 86_400_000)}`,
    }[opts.view];
    const position = opts.after
      ? Prisma.sql`(timestamptz 'epoch' + ${opts.after.micros}::bigint * interval '1 microsecond', ${opts.after.id}::uuid)`
      : null;
    // Visitor messages since the assignee last wrote, or since they took the chat.
    const unread =
      opts.view === 'mine'
        ? Prisma.sql`(SELECT count(*)::int FROM agent_conversation_messages v
            WHERE v.conversation_id = h.conversation_id AND v.kind = 'visitor'
              AND v.created_at > GREATEST(h.taken_at, (
                SELECT max(m.created_at) FROM agent_conversation_messages m
                WHERE m.conversation_id = h.conversation_id AND m.kind = 'member' AND m.user_id = h.taken_by)))`
        : Prisma.sql`0`;

    const rows = await prisma.$queryRaw<
      Array<{
        id: string;
        conversation_id: string;
        agent_id: string;
        agent_name: string;
        status: string;
        outcome: string | null;
        reason: string;
        requested_at: Date;
        taken_at: Date | null;
        taken_by: string | null;
        taker_name: string | null;
        last_visitor_message: string | null;
        unread: number;
        micros: string;
      }>
    >(Prisma.sql`
      SELECT h.id, h.conversation_id, h.agent_id, a.name AS agent_name, h.status::text AS status,
             h.outcome::text AS outcome, h.reason, h.requested_at, h.taken_at, h.taken_by,
             COALESCE(NULLIF(trim(u.display_name), ''), u.email) AS taker_name,
             ${lastVisitorMessageSql(Prisma.sql`h.conversation_id`)} AS last_visitor_message,
             ${unread} AS unread,
             (extract(epoch FROM ${column}) * 1000000)::bigint::text AS micros
      FROM agent_handovers h
      JOIN agents a ON a.id = h.agent_id AND a.deleted_at IS NULL
      JOIN agent_conversations c ON c.id = h.conversation_id AND c.deleted_at IS NULL
      LEFT JOIN users u ON u.id = h.taken_by
      WHERE h.team_id = ${teamId}::uuid
        AND ${filter}
        ${opts.agentId ? Prisma.sql`AND h.agent_id = ${opts.agentId}::uuid` : Prisma.empty}
        ${position ? (asc ? Prisma.sql`AND (${column}, h.id) > ${position}` : Prisma.sql`AND (${column}, h.id) < ${position}`) : Prisma.empty}
      ORDER BY ${column} ${Prisma.raw(asc ? 'ASC' : 'DESC')}, h.id ${Prisma.raw(asc ? 'ASC' : 'DESC')}
      LIMIT ${opts.limit}`);

    const lastRow = rows[rows.length - 1];
    return {
      rows: rows.map((r) => ({
        handoverId: r.id,
        conversationId: r.conversation_id,
        agentId: r.agent_id,
        agentName: r.agent_name,
        status: r.status,
        outcome: r.outcome,
        reason: r.reason,
        requestedAt: r.requested_at,
        takenAt: r.taken_at,
        assignee: r.taken_by ? { id: r.taken_by, name: r.taker_name ?? '' } : null,
        lastVisitorMessage: r.last_visitor_message,
        unread: r.unread,
      })),
      next: rows.length === opts.limit && lastRow ? { micros: lastRow.micros, id: lastRow.id } : null,
    };
  }

  /**
   * @param conversationId - Conversation UUID.
   * @returns Its newest live visitor message, else the visitor's message of its newest run that
   *   had one; null when there is neither.
   */
  async lastVisitorMessage(conversationId: string): Promise<string | null> {
    const rows = await prisma.$queryRaw<Array<{ last: string | null }>>(Prisma.sql`
      SELECT ${lastVisitorMessageSql(Prisma.sql`${conversationId}::uuid`)} AS last`);
    return rows[0]?.last ?? null;
  }

  /** Locks a handover row and reads what the transitions decide on. */
  private async lockHandover(
    tx: Prisma.TransactionClient,
    handoverId: string,
  ): Promise<{ status: string; taken_by: string | null } | undefined> {
    const rows = await tx.$queryRaw<Array<{ status: string; taken_by: string | null }>>(Prisma.sql`
      SELECT status::text AS status, taken_by FROM agent_handovers WHERE id = ${handoverId}::uuid FOR UPDATE`);
    return rows[0];
  }

  /**
   * @param userId - User UUID.
   * @returns Their display name; null when they have none or no longer exist.
   */
  async displayName(userId: string): Promise<string | null> {
    const user = await prisma.user.findUnique({ where: { id: userId }, select: { displayName: true } });
    return user?.displayName ?? null;
  }

  /**
   * @param conversationId - Conversation UUID.
   * @returns Its mode, in `human` mode the assignee's display name, and in `waiting` mode when the
   *   wait started; null when it does not exist.
   */
  async liveState(conversationId: string): Promise<LiveState | null> {
    const row = await prisma.agentConversation.findUnique({
      where: { id: conversationId },
      select: {
        mode: true,
        assignedUser: { select: { displayName: true } },
        handovers: { where: { status: 'open' }, select: { requestedAt: true }, take: 1 },
      },
    });
    if (!row) return null;
    return {
      mode: row.mode,
      assignee: row.mode === 'human' ? { displayName: row.assignedUser?.displayName ?? null } : null,
      waitingSince: row.mode === 'waiting' ? (row.handovers[0]?.requestedAt ?? null) : null,
    };
  }

  /**
   * The conversation's live lines, oldest first, for the visitor's view. `no_one_available` events
   * are left out: they are kept for the record, and the visitor already read that text in the
   * agent's answer.
   *
   * @param conversationId - Conversation UUID.
   * @returns Every visitor, member and event row except `no_one_available` events.
   */
  async visitorLines(conversationId: string): Promise<LiveLine[]> {
    return this.lines({ conversationId, OR: [{ event: null }, { event: { not: 'no_one_available' } }] });
  }

  /**
   * Every live line of a conversation, oldest first, for the dashboard: the team may see the
   * `no_one_available` events a visitor does not.
   *
   * @param conversationId - Conversation UUID.
   * @returns All its visitor, member and event rows.
   */
  async allLines(conversationId: string): Promise<LiveLine[]> {
    return this.lines({ conversationId });
  }

  /**
   * The newest live lines the agent's model may be shown again: visitor and member lines and
   * `timed_out` events. `no_one_available` is not replayed (the model wrote its own reply in that
   * run) and the joined/left/ended events are not either.
   *
   * @param conversationId - Conversation UUID.
   * @param limit - Most rows to return; the caller's byte cap makes the exact cut.
   * @returns Up to `limit` rows, oldest first.
   */
  async replayLines(conversationId: string, limit: number): Promise<LiveLine[]> {
    const rows = await this.lines(
      { conversationId, OR: [{ kind: { in: ['visitor', 'member'] } }, { event: 'timed_out' }] },
      'desc',
      limit,
    );
    return rows.reverse();
  }

  private async lines(
    where: Prisma.AgentConversationMessageWhereInput,
    direction: 'asc' | 'desc' = 'asc',
    take?: number,
  ): Promise<LiveLine[]> {
    const rows = await prisma.agentConversationMessage.findMany({
      where,
      orderBy: [{ createdAt: direction }, { id: direction }],
      ...(take !== undefined ? { take } : {}),
      select: { id: true, kind: true, content: true, event: true, createdAt: true, user: { select: { displayName: true, email: true } } },
    });
    return rows.map((r) => ({
      id: r.id,
      kind: r.kind,
      content: r.content,
      event: r.event,
      userDisplayName: r.user?.displayName ?? null,
      userEmail: r.user?.email ?? null,
      createdAt: r.createdAt,
    }));
  }

  /**
   * @param conversationId - Conversation UUID.
   * @returns Its mode, or null when it does not exist.
   */
  async conversationMode(conversationId: string): Promise<LiveChatMode | null> {
    const row = await prisma.agentConversation.findUnique({ where: { id: conversationId }, select: { mode: true } });
    return row?.mode ?? null;
  }

  /**
   * @param conversationId - Conversation UUID.
   * @returns The id of its open or taken handover (a conversation has at most one), or null
   *   when every handover of it has ended or it never had one.
   */
  async activeHandoverId(conversationId: string): Promise<string | null> {
    const row = await prisma.agentHandover.findFirst({
      where: { conversationId, status: { in: ['open', 'taken'] } },
      select: { id: true },
    });
    return row?.id ?? null;
  }
}

/** Filter for a chat quiet since before `idleBefore`: last live message, else the take time. */
function idleWhere(idleBefore: Date): Prisma.AgentHandoverWhereInput {
  return {
    OR: [
      { conversation: { lastLiveMessageAt: { lt: idleBefore } } },
      { conversation: { lastLiveMessageAt: null }, takenAt: { lt: idleBefore } },
    ],
  };
}
