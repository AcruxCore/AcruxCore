import { useEffect } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { api } from '@/api/client';
import { liveChatKeys, type PresenceResult, type PresenceState } from '@/api/live-chat';
import { useAuth } from '@/auth/AuthContext';
import { useLiveChatEnabled } from './useLiveChatEnabled';

/** How often the dashboard tells the server it is open. The server counts a teammate Available for 90 s. */
export const HEARTBEAT_INTERVAL_MS = 30_000;

const INPUT_EVENTS = ['keydown', 'mousedown', 'mousemove', 'wheel', 'touchstart'] as const;

/** Input listeners record at most once per this long; mousemove fires hundreds of times a second. */
const INPUT_THROTTLE_MS = 1000;

/**
 * Keeps the caller's presence fresh while the dashboard is open: posts
 * `{ lastInputAt }` (the newest keyboard, mouse, wheel or touch input in this tab) once on
 * mount and then every 30 s. Mount it once, in the app shell. Does nothing for viewers, nor
 * while no agent of the team has live chat on (the same check that shows the header switch).
 * Each answer is written into the presence query: when the server sets the teammate Away after
 * 30 idle minutes, the team's Available count often does not move, so no presence event comes
 * and the answer is the only way the header learns it. A failed heartbeat is ignored; the next
 * one retries.
 */
export function usePresenceHeartbeat(): void {
  const { canWrite, me } = useAuth();
  const enabled = useLiveChatEnabled();
  const teamId = me?.team.id;
  const qc = useQueryClient();
  useEffect(() => {
    if (!canWrite || !teamId || !enabled) return;
    let lastInput = Date.now();
    let recordedAt = 0;
    const onInput = (): void => {
      const now = Date.now();
      if (now - recordedAt < INPUT_THROTTLE_MS) return;
      recordedAt = now;
      lastInput = now;
    };
    const beat = (): void => {
      api<PresenceResult>('/live-chat/presence/heartbeat', { method: 'POST', body: { lastInputAt: new Date(lastInput).toISOString() } }).then(
        (r) => qc.setQueryData<PresenceState>(liveChatKeys.presence, { me: { available: r.available }, availableCount: r.availableCount }),
        () => undefined,
      );
    };
    for (const name of INPUT_EVENTS) window.addEventListener(name, onInput, { passive: true });
    beat();
    const timer = setInterval(beat, HEARTBEAT_INTERVAL_MS);
    return () => {
      clearInterval(timer);
      for (const name of INPUT_EVENTS) window.removeEventListener(name, onInput);
    };
  }, [canWrite, teamId, enabled, qc]);
}
