import type { Request, Response, NextFunction } from 'express';
import { SseWriter } from '../../agents/runs/sse';
import { sessionTeam } from '../../shared/middleware';
import { PresenceService } from '../presence/presence.service';
import type { LiveChatEvent } from '../live-chat.types';
import { subscribeReady, teamChannel } from './live-chat-bus';

/** `GET /live-chat/events`: one Server-Sent Events stream per dashboard tab, for the session's team. */
export class DashboardStreamController {
  constructor(private readonly presence = new PresenceService()) {}

  /**
   * Subscribes to the team's channel (and waits for Redis to confirm), then sends
   * `presence { availableCount }` first and every team event after it, named by its `type`.
   * Events published while the count is read are held and follow it. `message` events go out
   * for every chat of the team; the client keeps the ones for the chat it has open. Pings every
   * 15 s; unsubscribes when the client leaves.
   *
   * Access is checked again on every ping: once the session is signed out, or the member is
   * removed from the team (their active team is then another one), the stream unsubscribes and
   * ends, so no later visitor or teammate message reaches them. A check that fails for another
   * reason ends the stream too; the dashboard reconnects and is authenticated afresh.
   */
  stream = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    let unsubscribe: (() => void) | undefined;
    let gone = false;
    res.on('close', () => {
      gone = true;
      unsubscribe?.();
    });
    const teamId = req.teamId!;
    let checking = false;
    const recheck = async (): Promise<void> => {
      if (checking || gone) return;
      checking = true;
      try {
        const session = await sessionTeam(req.headers);
        if (session?.teamId === teamId) return;
      } catch (err) {
        console.error('[live-chat] dashboard stream access check failed; ending the stream', err);
      } finally {
        checking = false;
      }
      gone = true;
      unsubscribe?.();
      writer.end();
    };
    const writer = new SseWriter(res, undefined, () => void recheck());
    try {
      const send = (e: LiveChatEvent): void => {
        const { type, ...data } = e;
        writer.send(type, data);
      };
      let ready = false;
      const held: LiveChatEvent[] = [];
      const off = await subscribeReady(teamChannel(teamId), (e) => (ready ? send(e) : held.push(e)));
      if (gone) {
        off();
        return;
      }
      unsubscribe = off;
      const available = await this.presence.availableUserIds(teamId);
      if (gone) return;
      writer.send('presence', { availableCount: available.length });
      ready = true;
      for (const e of held) send(e);
    } catch (err) {
      unsubscribe?.();
      next(err);
    }
  };
}
