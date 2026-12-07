import type { Prisma } from '@prisma/client';
import { publish, teamChannel } from '../events/live-chat-bus';
import { PRESENCE_IDLE_MS, PRESENCE_SEEN_WINDOW_MS, type PresenceDto, type PresenceStateDto } from '../live-chat.types';
import { PresenceRepository } from './presence.repository';

/** "Available for chats": who in a team can take a live conversation right now. */
export class PresenceService {
  constructor(private readonly repo = new PresenceRepository()) {}

  /**
   * Switches a teammate on or off. The controller restricts this to owner, admin and editor.
   *
   * @param teamId - Active team.
   * @param userId - The teammate.
   * @param available - Desired switch value.
   * @returns The computed state after the change.
   */
  async setAvailable(teamId: string, userId: string, available: boolean): Promise<PresenceDto> {
    const before = await this.availableUserIds(teamId);
    await this.repo.setAvailable(teamId, userId, available, new Date());
    return this.afterChange(teamId, userId, before.length);
  }

  /**
   * Records that a dashboard tab is open and when the user last touched it.
   *
   * @param teamId - Active team.
   * @param userId - The teammate.
   * @param lastInputAt - Newest input in any tab; a time in the future is treated as now.
   * @returns The computed state; `available` is false once the input is over 30 minutes old, or
   *   when the previous heartbeat is over 90 s old (no tab was open), until the switch is clicked.
   */
  async heartbeat(teamId: string, userId: string, lastInputAt: Date): Promise<PresenceDto> {
    const now = new Date();
    const input = lastInputAt.getTime() > now.getTime() ? now : lastInputAt;
    const before = await this.availableUserIds(teamId, now);
    await this.repo.heartbeat(teamId, userId, input, now);
    return this.afterChange(teamId, userId, before.length);
  }

  /**
   * @param teamId - Active team.
   * @param now - Clock reading to measure the windows from.
   * @param tx - Optional transaction for callers that must read inside their own.
   * @returns Ids of teammates who are Available (switch on, seen within 90 s, active within 30 min).
   */
  async availableUserIds(teamId: string, now: Date = new Date(), tx?: Prisma.TransactionClient): Promise<string[]> {
    return this.repo.availableUserIds(teamId, now, tx);
  }

  /**
   * @param teamId - Active team.
   * @param userId - The caller.
   * @returns The caller's computed state and the team's Available count.
   */
  async get(teamId: string, userId: string): Promise<PresenceStateDto> {
    const [ids, row] = await Promise.all([this.availableUserIds(teamId), this.repo.find(teamId, userId)]);
    const now = Date.now();
    const fresh =
      !!row &&
      row.available &&
      row.lastSeenAt.getTime() >= now - PRESENCE_SEEN_WINDOW_MS &&
      row.lastInputAt.getTime() >= now - PRESENCE_IDLE_MS;
    // A viewer's row can look fresh yet never counts, so trust the role-filtered list too.
    return { me: { available: fresh && ids.includes(userId) }, availableCount: ids.length };
  }

  /**
   * Reads the state after a write and tells the team's dashboards only if the Available count
   * moved. Every open dashboard heartbeats every 30 s, so publishing on each one would make
   * every tab of the team refetch for nothing.
   */
  private async afterChange(teamId: string, userId: string, countBefore: number): Promise<PresenceDto> {
    const state = await this.get(teamId, userId);
    if (state.availableCount !== countBefore) {
      void publish(teamChannel(teamId), { type: 'presence', availableCount: state.availableCount });
    }
    return { available: state.me.available, availableCount: state.availableCount };
  }
}
