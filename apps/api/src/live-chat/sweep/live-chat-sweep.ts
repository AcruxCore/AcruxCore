import { parseLeadSettings } from '../../agents/leads/leads.types';
import { isVisitorOnline } from '../events/visitor-presence';
import { CHAT_ENDED_COPY, noOneFreeCopy } from '../live-chat.types';
import { HandoversRepository } from '../handovers/handovers.repository';
import { HandoversService } from '../handovers/handovers.service';

/** A waiting chat whose visitor has shown no marker for this long is abandoned. */
export const VISITOR_GONE_MS = 60_000;
/** A human chat with no message for this long is closed. */
export const IDLE_CLOSE_MS = 30 * 60_000;
/** The shortest wait limit an agent may set (seconds); no open chat younger than this can time out. */
const MIN_WAIT_SECONDS = 30;

/** How many chats one sweep ended, by outcome. */
export interface LiveChatSweepResult {
  timedOut: number;
  visitorLeft: number;
  idleClosed: number;
}

const repo = new HandoversRepository();
const service = new HandoversService(repo);

/**
 * Ends live chats that nobody is attending, using the same locked, conditional transition as
 * the API's own endings, so it is idempotent and safe to run in two processes at once: a chat
 * taken, returned, closed or messaged since it was read is skipped.
 *
 * A chat whose run is still writing the reply is skipped: the widget shows the waiting line and
 * marks the visitor online only once that reply has arrived.
 *
 * Order for an open chat (explicit, and tested): a chat whose visitor marker has been gone for
 * 60 s, counted from when its run ended, is `visitor_left`, even past its wait limit, because
 * nobody was there to miss the teammate. Only the others are checked against the wait limit, and then end `timed_out` with
 * the leave-a-message copy. A `visitor_left` ending writes no event row (the visitor sees
 * nothing) but still tells the team and returns the conversation to the agent.
 * Taken chats idle for 30 minutes end `idle_closed`.
 *
 * @param now - The instant to measure from. Injectable so a test can pick it.
 * @returns How many chats ended, by outcome.
 */
export async function processLiveChatSweep(now: Date = new Date()): Promise<LiveChatSweepResult> {
  const result: LiveChatSweepResult = { timedOut: 0, visitorLeft: 0, idleClosed: 0 };

  const open = await repo.openForSweep(new Date(now.getTime() - MIN_WAIT_SECONDS * 1000));
  for (const c of open) {
    if (c.run?.running) continue;
    const ageMs = now.getTime() - c.requestedAt.getTime();
    // A returned chat has a newer requestedAt than its run's end, so take the later of the two.
    const shownAt = Math.max(c.requestedAt.getTime(), c.run?.endedAt?.getTime() ?? 0);
    const guard = { status: 'open' as const, requestedAt: c.requestedAt };
    let outcome: 'visitor_left' | 'timed_out' | null = null;
    if (now.getTime() - shownAt > VISITOR_GONE_MS && !(await isVisitorOnline(c.conversationId))) outcome = 'visitor_left';
    else if (ageMs > c.waitSeconds * 1000) outcome = 'timed_out';
    if (!outcome) continue;

    const event =
      outcome === 'timed_out'
        ? { name: 'timed_out', content: noOneFreeCopy(c.leadCapture, parseLeadSettings(c.leadSettings).contact) }
        : null;
    const ended = await repo.endSwept({ teamId: c.teamId, handoverId: c.handoverId, conversationId: c.conversationId, outcome, event, guard }, now);
    if (!ended) continue;
    await service.publishEnded(c.teamId, [ended], outcome);
    if (outcome === 'timed_out') result.timedOut += 1;
    else result.visitorLeft += 1;
  }

  const idleBefore = new Date(now.getTime() - IDLE_CLOSE_MS);
  for (const c of await repo.idleForSweep(idleBefore)) {
    const ended = await repo.endSwept(
      {
        teamId: c.teamId,
        handoverId: c.handoverId,
        conversationId: c.conversationId,
        outcome: 'idle_closed',
        event: { name: 'ended', content: CHAT_ENDED_COPY },
        guard: { status: 'taken', idleBefore },
      },
      now,
    );
    if (!ended) continue;
    await service.publishEnded(c.teamId, [ended], 'idle_closed');
    result.idleClosed += 1;
  }
  return result;
}
