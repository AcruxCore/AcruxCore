// Concrete files, not barrels: the agent runner calls `request` from apps/worker (agent eval
// cells), whose dependency graph must stay Express-free.
import type { AgentConversationMessage, AgentHandover, agent_handover_outcome } from '@prisma/client';
import type { LeadContact } from '../../agents/leads/leads.types';
import { AppError, NotFoundError, ValidationError } from '../../shared/errors';
import { conversationChannel, publish, teamChannel } from '../events/live-chat-bus';
import { isVisitorOnline } from '../events/visitor-presence';
import {
  CHAT_ENDED_COPY,
  memberJoinedCopy,
  memberLeftCopy,
  noOneFreeCopy,
  type LiveChatEvent,
  type LiveChatMemberRef,
  type LiveChatMode,
} from '../live-chat.types';
import { firstName } from '../member-name';
import { PresenceRepository } from '../presence/presence.repository';
import { decodeChatCursor, encodeChatCursor } from './chat-cursor';
import { HandoversRepository, type EndedHandover, type LiveLine } from './handovers.repository';
import type { ChatListItemDto, ListChatsQuery } from './handovers.types';
import { CONNECTED_TOOL_MESSAGE, MAX_HANDOVER_REASON_CHARS, notConnectedToolMessage } from './request-human-tool';

/** Where a `request_human` call happened. */
export interface HumanRequestContext {
  teamId: string;
  agentId: string;
  /** Shown on the dashboard's waiting card. */
  agentName: string;
  conversationId: string;
  runId: string;
  /** The agent's lead capture switch, as read when the run started; decides the missed-chat wording. */
  leadCapture: boolean;
  /** The agent's lead contact method, as read when the run started. */
  leadContact: LeadContact;
  /** The visitor's message this run answers, for the waiting card; null when the run has none. */
  visitorMessage: string | null;
}

/** What one `request_human` call returns: the model's result plus the id for the span. */
export interface HumanRequestResult {
  connected: boolean;
  /** Model-facing instruction. */
  message: string;
  /** The handover opened, reused or recorded as missed; null when live chat was no longer on. */
  handoverId: string | null;
}

/** One line of a conversation's live chat as the visitor's view needs it. */
export interface VisitorLiveLine {
  /** The stored row id; the same id the widget stream's `message` event carries. */
  id: string;
  kind: 'visitor' | 'member' | 'event';
  content: string;
  /** The teammate's first name; set on `member` lines only. */
  memberName?: string;
  createdAt: Date;
}

/** What the visitor's view of a conversation adds to its runs. */
export interface VisitorLiveView {
  mode: LiveChatMode;
  /** The assigned teammate while the mode is `human`; null otherwise. */
  member: LiveChatMemberRef | null;
  /** When the current wait started while the mode is `waiting`; null otherwise. */
  waitingSince: Date | null;
  /** Live lines, oldest first, without `no_one_available` events. */
  lines: VisitorLiveLine[];
}

/** The reason as stored: trimmed, without NUL characters, at most 500 whole characters. */
function cutReason(raw: string): string {
  return Array.from(raw.replace(/\u0000/g, '').trim()).slice(0, MAX_HANDOVER_REASON_CHARS).join('');
}

/**
 * Live chat handovers: opening one from the agent's `request_human` tool; the teammate's take,
 * answer, return and close; the dashboard's lists; and ending open ones when the API takes live
 * chat away (live chat off, agent or conversation deleted). Events are published after the
 * transaction commits, through the bounded publish that never throws.
 *
 * Every ending publishes the conversation's `message` for its event row before the `mode` event:
 * the widget stream ends on `mode agent`, so a line published after it would never be shown.
 */
export class HandoversService {
  constructor(
    private readonly repo = new HandoversRepository(),
    private readonly presence = new PresenceRepository(),
  ) {}

  /**
   * Handles one `request_human` call. Never refuses: every outcome is an answer for the model.
   *
   * - The conversation already has an open or taken handover: that one is returned, connected.
   * - No teammate is Available: an `ended/no_one_available` handover and a `no_one_available`
   *   event row (the missed-chat text, kept for the record) are stored, and `chat.ended` is
   *   published to the team so open dashboards list it under Missed; not connected.
   * - Otherwise: an `open` handover, the conversation goes to `waiting`, and `chat.waiting` is
   *   published to the team and `mode` to the conversation; connected.
   * - Live chat was switched off, or the agent or conversation deleted, during the run: nothing
   *   is stored; not connected.
   *
   * @param ctx - Where the call happened.
   * @param reason - The model's `reason` argument; cut to 500 characters.
   * @returns The result for the model and the span.
   * @throws Only for a database failure, which the runner hands to the model as an error.
   */
  async request(ctx: HumanRequestContext, reason: string): Promise<HumanRequestResult> {
    const now = new Date();
    const notConnected = notConnectedToolMessage(ctx.leadCapture, ctx.leadContact);
    const out = await this.repo.request(
      {
        teamId: ctx.teamId,
        agentId: ctx.agentId,
        conversationId: ctx.conversationId,
        runId: ctx.runId,
        reason: cutReason(reason),
        noOneFreeContent: noOneFreeCopy(ctx.leadCapture, ctx.leadContact),
      },
      now,
    );
    switch (out.kind) {
      case 'unavailable':
        return { connected: false, message: notConnected, handoverId: null };
      case 'no_one_available':
        // Open dashboards list it under Missed straight away.
        await publish(teamChannel(ctx.teamId), { type: 'chat.ended', handoverId: out.handover.id, outcome: 'no_one_available' });
        return { connected: false, message: notConnected, handoverId: out.handover.id };
      case 'existing':
        return { connected: true, message: CONNECTED_TOOL_MESSAGE, handoverId: out.handover.id };
      case 'opened': {
        const h = out.handover;
        await publish(teamChannel(ctx.teamId), {
          type: 'chat.waiting',
          handoverId: h.id,
          conversationId: ctx.conversationId,
          agent: ctx.agentName,
          reason: h.reason,
          lastVisitorMessage: ctx.visitorMessage,
          requestedAt: h.requestedAt.toISOString(),
        });
        await publish(conversationChannel(ctx.conversationId), { type: 'mode', conversationId: ctx.conversationId, mode: 'waiting' });
        return { connected: true, message: CONNECTED_TOOL_MESSAGE, handoverId: h.id };
      }
    }
  }

  /**
   * Ends every open or taken handover of an agent. Called when its live chat is switched off and
   * when it is deleted. Each conversation goes back to `agent` with a "The chat with the team has
   * ended." event; `chat.ended` goes to the team, and the event's `message` and then `mode` to
   * each conversation.
   *
   * @param teamId - Isolation boundary.
   * @param agentId - The agent.
   * @param outcome - Why they ended (`closed_by_member` for the API's own endings).
   * @returns How many handovers were ended.
   */
  async endAllForAgent(teamId: string, agentId: string, outcome: agent_handover_outcome): Promise<number> {
    const ended = await this.repo.endActive({ teamId, agentId }, outcome, CHAT_ENDED_COPY, new Date());
    await this.publishEnded(teamId, ended, outcome);
    return ended.length;
  }

  /**
   * Ends the open or taken handover of one conversation, as {@link endAllForAgent} does for a
   * whole agent. Called when the conversation is deleted.
   *
   * @param teamId - Isolation boundary.
   * @param conversationId - The conversation.
   * @param outcome - Why it ended.
   * @returns How many handovers were ended (0 or 1).
   */
  async endForConversation(teamId: string, conversationId: string, outcome: agent_handover_outcome): Promise<number> {
    const ended = await this.repo.endActive({ teamId, conversationId }, outcome, CHAT_ENDED_COPY, new Date());
    await this.publishEnded(teamId, ended, outcome);
    return ended.length;
  }

  /**
   * A teammate takes a waiting chat, or takes over one whose assignee is not Available.
   *
   * On success the handover is `taken`, the conversation is `human` and assigned to the caller,
   * and a "<Name> joined the chat" event row is added. After commit, `chat.taken` goes to the
   * team, and `mode` (with the teammate's first name) and the event's `message` to the
   * conversation.
   *
   * @param teamId - Isolation boundary.
   * @param userId - The teammate taking it; must be Available.
   * @param handoverId - The handover.
   * @returns The taken handover.
   * @throws {NotFoundError} No such handover in this team.
   * @throws {AppError} 409 `NOT_AVAILABLE` when the caller is not Available.
   * @throws {AppError} 409 `HANDOVER_ALREADY_TAKEN` when an Available teammate has it; the
   *   message names them and `details.takenBy` holds their first name. When that teammate is
   *   the caller, the message is "You already have this chat." and there is no `takenBy`.
   * @throws {AppError} 409 `HANDOVER_ENDED` when the handover has already ended.
   */
  async take(teamId: string, userId: string, handoverId: string): Promise<AgentHandover> {
    const name = firstName(await this.repo.displayName(userId));
    const out = await this.repo.take({ teamId, userId, handoverId, joinedContent: memberJoinedCopy(name) }, new Date());
    switch (out.kind) {
      case 'not_found':
        throw new NotFoundError('Handover not found.');
      case 'not_available':
        throw new AppError('Go Available before taking a chat.', 409, 'NOT_AVAILABLE');
      case 'ended':
        throw endedError();
      case 'already_taken': {
        if (out.takerId === userId) throw new AppError('You already have this chat.', 409, 'HANDOVER_ALREADY_TAKEN');
        const taker = firstName(out.takerDisplayName);
        throw new AppError(`${taker} already took this chat.`, 409, 'HANDOVER_ALREADY_TAKEN', { takenBy: taker });
      }
      case 'taken': {
        const conversationId = out.handover.conversationId;
        await publish(teamChannel(teamId), { type: 'chat.taken', handoverId, by: name });
        await publish(conversationChannel(conversationId), { type: 'mode', conversationId, mode: 'human', member: { firstName: name } });
        await publish(conversationChannel(conversationId), messageEvent(out.event));
        return out.handover;
      }
    }
  }

  /**
   * The assigned teammate writes to the visitor. Stores a `member` row, restarts the idle clock,
   * and after commit publishes `message` (with the teammate's first name) to the team and the
   * conversation.
   *
   * @param teamId - Isolation boundary.
   * @param userId - The teammate; must be the handover's assignee.
   * @param handoverId - The handover.
   * @param content - The message, already validated (1–2000 characters).
   * @returns The stored row.
   * @throws {NotFoundError} No such handover in this team.
   * @throws {AppError} 409 `HANDOVER_NOT_YOURS` when the handover is not taken by the caller.
   */
  async postMessage(teamId: string, userId: string, handoverId: string, content: string): Promise<AgentConversationMessage> {
    const out = await this.repo.postMemberMessage({ teamId, userId, handoverId, content }, new Date());
    if (out.kind === 'not_found') throw new NotFoundError('Handover not found.');
    if (out.kind === 'not_yours') throw notYoursError();
    const event = messageEvent(out.message, { firstName: firstName(await this.repo.displayName(userId)) });
    await publish(teamChannel(teamId), event);
    await publish(conversationChannel(out.message.conversationId), event);
    return out.message;
  }

  /**
   * The assignee hands a chat back to the queue: it waits again with a new wait limit.
   *
   * After commit, `chat.returned` and a fresh `chat.waiting` (so every dashboard shows the card
   * again) go to the team, and the "<Name> left the chat" `message` and then `mode waiting` go to
   * the conversation.
   *
   * @param teamId - Isolation boundary.
   * @param userId - The teammate returning it; must be its assignee.
   * @param handoverId - The handover.
   * @returns The handover, `open` again.
   * @throws {NotFoundError} No such handover in this team.
   * @throws {AppError} 409 `HANDOVER_ENDED` when it has ended.
   * @throws {AppError} 409 `HANDOVER_NOT_YOURS` when it is waiting or someone else has it.
   */
  async returnToQueue(teamId: string, userId: string, handoverId: string): Promise<AgentHandover> {
    const name = firstName(await this.repo.displayName(userId));
    const out = await this.repo.returnToQueue({ teamId, userId, handoverId, leftContent: memberLeftCopy(name) }, new Date());
    switch (out.kind) {
      case 'not_found':
        throw new NotFoundError('Handover not found.');
      case 'ended':
        throw endedError();
      case 'not_yours':
        throw notYoursError();
      case 'returned': {
        const h = out.handover;
        await publish(teamChannel(teamId), { type: 'chat.returned', handoverId });
        await publish(teamChannel(teamId), {
          type: 'chat.waiting',
          handoverId,
          conversationId: h.conversationId,
          agent: out.agentName,
          reason: h.reason,
          lastVisitorMessage: await this.repo.lastVisitorMessage(h.conversationId),
          requestedAt: h.requestedAt.toISOString(),
        });
        await publish(conversationChannel(h.conversationId), messageEvent(out.event));
        await publish(conversationChannel(h.conversationId), { type: 'mode', conversationId: h.conversationId, mode: 'waiting' });
        return h;
      }
    }
  }

  /**
   * Closes a taken chat: the agent answers the visitor again. Allowed for the assignee, and for
   * any Available teammate when the assignee is not Available (stepped away, or their account
   * is gone). The visitor reads "<assignee's name> left the chat".
   *
   * After commit, `chat.ended` goes to the team, and the event's `message` and then `mode agent`
   * to the conversation.
   *
   * @param teamId - Isolation boundary.
   * @param userId - The teammate closing it.
   * @param handoverId - The handover.
   * @returns The handover, `ended/closed_by_member`.
   * @throws {NotFoundError} No such handover in this team.
   * @throws {AppError} 409 `HANDOVER_ENDED` when it has already ended.
   * @throws {AppError} 409 `HANDOVER_NOT_YOURS` when it is waiting, or an Available teammate
   *   other than the caller has it, or the caller is neither its assignee nor Available.
   */
  async close(teamId: string, userId: string, handoverId: string): Promise<AgentHandover> {
    const out = await this.repo.close(
      { teamId, userId, handoverId, leftContent: (displayName) => memberLeftCopy(firstName(displayName)) },
      new Date(),
    );
    switch (out.kind) {
      case 'not_found':
        throw new NotFoundError('Handover not found.');
      case 'ended':
        throw endedError();
      case 'not_yours':
        throw notYoursError();
      case 'closed': {
        const conversationId = out.handover.conversationId;
        await publish(teamChannel(teamId), { type: 'chat.ended', handoverId, outcome: 'closed_by_member' });
        await publish(conversationChannel(conversationId), messageEvent(out.event));
        await publish(conversationChannel(conversationId), { type: 'mode', conversationId, mode: 'agent' });
        return out.handover;
      }
    }
  }

  /**
   * One page of a Live chat list. Presence is read once per call and the visitor's online
   * marker once per chat, concurrently (a page holds at most 100).
   *
   * @param teamId - Isolation boundary.
   * @param userId - The caller; decides `mine`, `others` and the unread counts.
   * @param query - Validated view, agent filter, cursor and page size.
   * @returns The page, in the view's order, and the next page's cursor (null on the last page).
   * @throws {ValidationError} The cursor is not one this endpoint issued.
   */
  async list(teamId: string, userId: string, query: ListChatsQuery): Promise<{ data: ChatListItemDto[]; nextCursor: string | null }> {
    const after = query.cursor === undefined ? undefined : decodeChatCursor(query.cursor);
    if (after === null) throw new ValidationError('cursor is not valid. Pass the nextCursor of a previous page.');
    const now = new Date();
    const [page, available] = await Promise.all([
      this.repo.listChats(teamId, userId, { view: query.view, agentId: query.agentId, after, limit: query.limit }, now),
      this.presence.availableUserIds(teamId, now),
    ]);
    const online = await Promise.all(page.rows.map((r) => isVisitorOnline(r.conversationId)));
    return {
      data: page.rows.map((r, i) => ({
        handoverId: r.handoverId,
        conversationId: r.conversationId,
        agentId: r.agentId,
        agentName: r.agentName,
        status: r.status,
        outcome: r.outcome,
        reason: r.reason,
        lastVisitorMessage: r.lastVisitorMessage,
        requestedAt: r.requestedAt.toISOString(),
        takenAt: r.takenAt?.toISOString() ?? null,
        assignee: r.assignee,
        assigneeAvailable: r.assignee !== null && available.includes(r.assignee.id),
        visitorOnline: online[i]!,
        unread: r.unread,
      })),
      nextCursor: page.next ? encodeChatCursor(page.next) : null,
    };
  }

  /**
   * Stores a visitor's message sent while the conversation is `waiting` or `human`: no run, no
   * model call. Restarts the idle clock and publishes `message` to the team and the conversation.
   *
   * @param teamId - Isolation boundary.
   * @param conversationId - The conversation, already checked to be the visitor's.
   * @param content - The message, already validated.
   * @returns The stored row's id, or null (nothing stored or published) when the conversation
   *   went back to `agent` mode since the caller read it; the caller then runs the agent.
   */
  async visitorMessage(teamId: string, conversationId: string, content: string): Promise<{ id: string } | null> {
    const row = await this.repo.addVisitorMessage({ teamId, conversationId, content }, new Date());
    if (!row) return null;
    const event = messageEvent(row);
    await publish(teamChannel(teamId), event);
    await publish(conversationChannel(conversationId), event);
    return { id: row.id };
  }

  /**
   * The live chat part of a visitor's view of their conversation.
   *
   * @param conversationId - The conversation, already checked to be the visitor's.
   * @returns Its mode, the assignee in `human` mode, when the wait started in `waiting` mode, and
   *   the live lines the visitor may see.
   * @throws {NotFoundError} The conversation does not exist.
   */
  async visitorView(conversationId: string): Promise<VisitorLiveView> {
    const [state, lines] = await Promise.all([this.liveState(conversationId), this.repo.visitorLines(conversationId)]);
    if (!state) throw new NotFoundError('Conversation not found.');
    return {
      ...state,
      lines: lines.map((l) => ({
        id: l.id,
        kind: l.kind,
        content: l.content,
        ...(l.kind === 'member' ? { memberName: firstName(l.userDisplayName) } : {}),
        createdAt: l.createdAt,
      })),
    };
  }

  /**
   * Every live line of a conversation for the dashboard, `no_one_available` events included.
   *
   * @param conversationId - Conversation UUID.
   * @returns Oldest first; `userName` is the teammate's full display name, else their email, else null.
   */
  async dashboardLines(
    conversationId: string,
  ): Promise<Array<{ id: string; kind: LiveLine['kind']; event: string | null; content: string; userName: string | null; createdAt: Date }>> {
    const lines = await this.repo.allLines(conversationId);
    return lines.map((l) => ({
      id: l.id,
      kind: l.kind,
      event: l.event,
      content: l.content,
      userName: l.userDisplayName?.trim() || l.userEmail,
      createdAt: l.createdAt,
    }));
  }

  /**
   * @param conversationId - Conversation UUID.
   * @returns Its mode, in `human` mode the assignee's first name, and in `waiting` mode when the
   *   current wait started; null when it does not exist.
   */
  async liveState(conversationId: string): Promise<{ mode: LiveChatMode; member: LiveChatMemberRef | null; waitingSince: Date | null } | null> {
    const state = await this.repo.liveState(conversationId);
    if (!state) return null;
    return {
      mode: state.mode,
      member: state.assignee ? { firstName: firstName(state.assignee.displayName) } : null,
      waitingSince: state.waitingSince,
    };
  }

  /**
   * @param conversationId - Conversation UUID.
   * @returns Its live chat mode, or null when it does not exist.
   */
  async conversationMode(conversationId: string): Promise<LiveChatMode | null> {
    return this.repo.conversationMode(conversationId);
  }

  /**
   * @param conversationId - Conversation UUID.
   * @returns The id of its open or taken handover, the one take, return, close and messages act
   *   on; null when none is open or taken.
   */
  async activeHandoverId(conversationId: string): Promise<string | null> {
    return this.repo.activeHandoverId(conversationId);
  }

  /**
   * Publishes endings after their transaction committed: `chat.ended` to the team, then to the
   * conversation the event's `message` (when there is one) and `mode agent`, in that order,
   * because the widget stream ends on `mode agent`.
   *
   * @param teamId - Isolation boundary.
   * @param ended - Handovers a repository call just ended.
   * @param outcome - Why they ended.
   */
  async publishEnded(teamId: string, ended: EndedHandover[], outcome: agent_handover_outcome): Promise<void> {
    for (const e of ended) {
      await publish(teamChannel(teamId), { type: 'chat.ended', handoverId: e.handoverId, outcome });
      if (e.event) await publish(conversationChannel(e.conversationId), messageEvent(e.event));
      await publish(conversationChannel(e.conversationId), { type: 'mode', conversationId: e.conversationId, mode: 'agent' });
    }
  }
}

/** 409 for a return or close on a handover that has ended. */
function endedError(): AppError {
  return new AppError('This chat has already ended.', 409, 'HANDOVER_ENDED');
}

/** 409 for an action only the assigned teammate (or, to close, a stand-in) may take. */
function notYoursError(): AppError {
  return new AppError('This chat is not assigned to you.', 409, 'HANDOVER_NOT_YOURS');
}

/** The bus `message` event for a stored row. */
function messageEvent(row: AgentConversationMessage, member?: LiveChatMemberRef): LiveChatEvent {
  return {
    type: 'message',
    conversationId: row.conversationId,
    id: row.id,
    kind: row.kind,
    content: row.content,
    ...(row.event ? { event: row.event } : {}),
    ...(member ? { member } : {}),
    createdAt: row.createdAt.toISOString(),
  };
}
