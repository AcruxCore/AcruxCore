import { useEffect, useRef } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { QueryClient } from '@tanstack/react-query';
import { SseFrameParser } from '@/api/sse-frames';
import type { LiveChatEvent } from '@/api/live-chat';
import { liveChatKeys } from '@/api/live-chat';
import { useAuth } from '@/auth/AuthContext';
import { readOrQuiet } from '@/lib/read-or-quiet';

/** Wait before reconnecting after the stream ends or fails; the last value repeats. */
export const RECONNECT_DELAYS_MS = [1000, 2000, 5000, 10_000] as const;

type Listener = (e: LiveChatEvent) => void;

interface Session {
  teamId: string;
  closed: boolean;
  abort: AbortController;
}

// One stream per tab, shared by every subscriber (ref-counted), so a page, the sidebar badge
// and the header can all listen without opening several connections.
const listeners = new Set<Listener>();
let session: Session | null = null;
let queryClient: QueryClient | null = null;

function refresh(e: LiveChatEvent): void {
  const qc = queryClient;
  if (!qc) return;
  // A presence change moves only the Available count; a visitor coming or going moves only the
  // lists' online dot. Refetching everything on those would make every open tab of the team
  // reload its lists whenever any teammate's switch or any visitor's window changed.
  if (e.type === 'presence') {
    void qc.invalidateQueries({ queryKey: liveChatKeys.presence });
    return;
  }
  if (e.type === 'visitor') {
    void qc.invalidateQueries({ queryKey: liveChatKeys.chatLists });
    return;
  }
  // No other event moves the Available count, so the presence query is left alone.
  void qc.invalidateQueries({ queryKey: liveChatKeys.chatLists });
  // Every other event can change an open thread: its rows, its mode or which handover Take acts
  // on (a Missed chat whose visitor asks again). Key: ['agents', 'conversation', agentId,
  // conversationId]. An event without a conversation (`chat.taken`, `chat.ended`, …) refreshes
  // every open conversation; only mounted queries refetch, so that is one or two requests.
  const cid = 'conversationId' in e ? e.conversationId : undefined;
  void qc.invalidateQueries({
    predicate: (q) => q.queryKey[0] === 'agents' && q.queryKey[1] === 'conversation' && (!cid || q.queryKey[3] === cid),
  });
}

// A listener that throws (new Notification(...) does on Chrome for Android) must not stop the
// others, nor drop the stream: an error out of the read loop would reconnect without closing it.
function dispatch(e: LiveChatEvent): void {
  refresh(e);
  for (const l of [...listeners]) {
    try {
      l(e);
    } catch (err) {
      console.error('[live-chat] an event listener threw', err);
    }
  }
}

function sleep(ms: number, s: Session): Promise<void> {
  return new Promise((resolve) => {
    const t = setTimeout(resolve, ms);
    s.abort.signal.addEventListener('abort', () => {
      clearTimeout(t);
      resolve();
    });
  });
}

/** Refetches every live chat list and open conversation: events sent while disconnected are lost. */
function refreshAll(): void {
  const qc = queryClient;
  if (!qc) return;
  void qc.invalidateQueries({ queryKey: liveChatKeys.all });
  void qc.invalidateQueries({ predicate: (q) => q.queryKey[0] === 'agents' && q.queryKey[1] === 'conversation' });
}

async function run(s: Session): Promise<void> {
  let attempt = 0;
  let reconnect = false;
  while (!s.closed) {
    try {
      const res = await fetch('/api/v1/live-chat/events', {
        headers: { Accept: 'text/event-stream' },
        credentials: 'same-origin',
        signal: s.abort.signal,
      });
      // Not signed in, or not allowed: retrying cannot help.
      if (res.status === 401 || res.status === 403) return;
      if (res.ok && res.body) {
        if (reconnect) refreshAll();
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        const parser = new SseFrameParser();
        let ended = false;
        try {
          for (;;) {
            // A stream that stops sending pings is dead even if its socket looks open.
            const { value, done } = await readOrQuiet(reader);
            if (done) {
              ended = true;
              break;
            }
            for (const frame of parser.push(decoder.decode(value, { stream: true }))) {
              attempt = 0;
              dispatch({ ...(frame.data as object), type: frame.event } as LiveChatEvent);
            }
          }
        } finally {
          // Leaving the loop any other way (a bad frame, say) must close this connection before
          // the next one opens, or the server keeps both subscriptions. The stream is being
          // dropped either way, so a cancel that fails leaves nothing to do.
          if (!ended && !s.closed) void reader.cancel().catch(() => undefined);
        }
      }
    } catch {
      // Network drop, a quiet stream or abort: fall through to the backoff (an abort has closed
      // the session).
    }
    if (s.closed) return;
    reconnect = true;
    await sleep(RECONNECT_DELAYS_MS[Math.min(attempt, RECONNECT_DELAYS_MS.length - 1)], s);
    attempt += 1;
  }
}

function closeSession(): void {
  if (!session) return;
  session.closed = true;
  session.abort.abort();
  session = null;
}

function subscribe(qc: QueryClient, teamId: string, listener: Listener): () => void {
  queryClient = qc;
  listeners.add(listener);
  if (session && session.teamId !== teamId) closeSession();
  if (!session) {
    session = { teamId, closed: false, abort: new AbortController() };
    void run(session);
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) closeSession();
  };
}

/**
 * Listens to the team's live chat stream (`GET /live-chat/events`) for as long as the calling
 * component is mounted. Every mounted caller shares one connection per tab. A `presence` event
 * refreshes only the presence query, a `visitor` event only the chat lists, and every other event
 * the chat lists and the affected conversation (every open one when the event names none). Reconnects after 1, 2, 5, then every 10 seconds, also when the stream sends
 * nothing for 45 s (the server pings every 15 s), and refetches every list and open conversation
 * on each reconnect, since events sent in the gap are lost. Reopens when the active team changes. Opens nothing for viewers, who only query.
 *
 * @param onEvent - Called for every event; may change between renders without reconnecting.
 */
export function useLiveChatEvents(onEvent?: (e: LiveChatEvent) => void): void {
  const qc = useQueryClient();
  const { me, canWrite } = useAuth();
  const teamId = me?.team.id;
  const handler = useRef(onEvent);
  handler.current = onEvent;
  useEffect(() => {
    if (!canWrite || !teamId) return;
    return subscribe(qc, teamId, (e) => handler.current?.(e));
  }, [qc, canWrite, teamId]);
}
