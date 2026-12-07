import { Prisma } from '@prisma/client';
import prisma from '../../shared/db/client';
import { PRESENCE_IDLE_MS, PRESENCE_SEEN_WINDOW_MS } from '../live-chat.types';

/** Raw presence row for one teammate. */
export interface PresenceRow {
  available: boolean;
  lastSeenAt: Date;
  lastInputAt: Date;
}

/** The only code that reads or writes `team_member_presence`. */
export class PresenceRepository {
  /**
   * Turns the switch on or off. Switching on also counts as a heartbeat and an input,
   * because the user just clicked.
   *
   * @param teamId - Team of the member.
   * @param userId - The member.
   * @param available - New switch value.
   * @param now - Clock reading used for the timestamps.
   */
  async setAvailable(teamId: string, userId: string, available: boolean, now: Date): Promise<void> {
    await prisma.teamMemberPresence.upsert({
      where: { teamId_userId: { teamId, userId } },
      create: { teamId, userId, available, lastSeenAt: now, lastInputAt: now },
      update: available ? { available, lastSeenAt: now, lastInputAt: now } : { available },
    });
  }

  /**
   * Records a heartbeat in one statement. `last_input_at` only moves forward. The switch is
   * stored off once the input is older than the idle limit, so a later tab cannot revive it,
   * and when the previous heartbeat is older than 90 s: no dashboard was open (the browser was
   * closed), so one that opens again must not come back Available without a click.
   *
   * @param teamId - Team of the member.
   * @param userId - The member.
   * @param lastInputAt - Newest input the client reports, already clamped to `now`.
   * @param now - Clock reading used for `last_seen_at`.
   */
  async heartbeat(teamId: string, userId: string, lastInputAt: Date, now: Date): Promise<void> {
    const idleBefore = new Date(now.getTime() - PRESENCE_IDLE_MS);
    const seenBefore = new Date(now.getTime() - PRESENCE_SEEN_WINDOW_MS);
    await prisma.$executeRaw(Prisma.sql`
      INSERT INTO team_member_presence (team_id, user_id, available, last_seen_at, last_input_at, updated_at)
      VALUES (${teamId}::uuid, ${userId}::uuid, false, ${now}, ${lastInputAt}, ${now})
      ON CONFLICT (team_id, user_id) DO UPDATE SET
        last_seen_at = EXCLUDED.last_seen_at,
        last_input_at = GREATEST(team_member_presence.last_input_at, EXCLUDED.last_input_at),
        available = team_member_presence.available
          AND team_member_presence.last_seen_at >= ${seenBefore}
          AND GREATEST(team_member_presence.last_input_at, EXCLUDED.last_input_at) >= ${idleBefore},
        updated_at = EXCLUDED.updated_at
    `);
  }

  /**
   * @param teamId - Team of the member.
   * @param userId - The member.
   * @returns The stored row, or null if the member never touched presence.
   */
  async find(teamId: string, userId: string): Promise<PresenceRow | null> {
    return prisma.teamMemberPresence.findUnique({
      where: { teamId_userId: { teamId, userId } },
      select: { available: true, lastSeenAt: true, lastInputAt: true },
    });
  }

  /**
   * Users who are Available right now: switch on, seen within 90 s, input within 30 min, and
   * still a team member with a role that may answer chats.
   *
   * @param teamId - Team to look in.
   * @param now - Clock reading to measure the windows from.
   * @param tx - Optional transaction, so a caller can read inside its own.
   * @returns User ids, in no particular order.
   */
  async availableUserIds(teamId: string, now: Date, tx?: Prisma.TransactionClient): Promise<string[]> {
    const seenAfter = new Date(now.getTime() - PRESENCE_SEEN_WINDOW_MS);
    const inputAfter = new Date(now.getTime() - PRESENCE_IDLE_MS);
    const rows = await (tx ?? prisma).$queryRaw<{ user_id: string }[]>(Prisma.sql`
      SELECT p.user_id
      FROM team_member_presence p
      JOIN team_members m ON m.team_id = p.team_id AND m.user_id = p.user_id
      WHERE p.team_id = ${teamId}::uuid
        AND p.available = true
        AND p.last_seen_at >= ${seenAfter}
        AND p.last_input_at >= ${inputAfter}
        AND m.role IN ('owner', 'admin', 'editor')
    `);
    return rows.map((r) => r.user_id);
  }
}
