import type IORedis from 'ioredis';
import { bounded } from './bounded';
import { getQueuePrefix, getRedisConnection } from '../../evaluations/queue/connection';
import {
  CONVERSATION_CHANNEL_PREFIX,
  TEAM_CHANNEL_PREFIX,
  type LiveChatEvent,
} from '../live-chat.types';

type Listener = (event: LiveChatEvent) => void;

let subscriber: IORedis | null = null;
const listeners = new Map<string, Set<Listener>>();
/** Per channel: resolves once Redis acknowledged its SUBSCRIBE (or after the one-second bound). */
const subscribed = new Map<string, Promise<void>>();

/**
 * Channel carrying every dashboard event for one team.
 * @param teamId - Team UUID.
 * @returns The prefixed channel name; the queue prefix keeps parallel test runs apart.
 */
export function teamChannel(teamId: string): string {
  return `${getQueuePrefix()}:${TEAM_CHANNEL_PREFIX}${teamId}`;
}

/**
 * Channel carrying the events of one conversation (widget stream and open dashboard chat).
 * @param conversationId - Conversation UUID.
 * @returns The prefixed channel name.
 */
export function conversationChannel(conversationId: string): string {
  return `${getQueuePrefix()}:${CONVERSATION_CHANNEL_PREFIX}${conversationId}`;
}

/** Lazily creates the one subscriber connection of this process. */
function getSubscriber(): IORedis {
  if (!subscriber) {
    const conn = getRedisConnection().duplicate();
    conn.on('message', (channel: string, raw: string) => {
      const set = listeners.get(channel);
      if (!set) return;
      let event: LiveChatEvent;
      try {
        event = JSON.parse(raw) as LiveChatEvent;
      } catch (err) {
        console.error('[live-chat] dropped unparseable event', err);
        return;
      }
      for (const fn of [...set]) {
        try {
          fn(event);
        } catch (err) {
          console.error('[live-chat] subscriber threw', err);
        }
      }
    });
    conn.on('error', (err) => console.error('[live-chat] subscriber error', err));
    subscriber = conn;
  }
  return subscriber;
}

/**
 * Publishes an event to a channel.
 *
 * Never throws and never waits longer than one second, so callers may `await` it after saving:
 * during a Redis outage the shared connection would otherwise queue the command forever. A lost
 * event only delays live delivery, and the next refetch shows the saved data.
 *
 * @param channel - A name from {@link teamChannel} or {@link conversationChannel}.
 * @param event - The event; sent as JSON.
 * @param connection - Redis connection; defaults to the shared one. Only tests pass another.
 */
export async function publish(
  channel: string,
  event: LiveChatEvent,
  connection: IORedis = getRedisConnection(),
): Promise<void> {
  await bounded(connection.publish(channel, JSON.stringify(event)).then(() => undefined), undefined, 'publish');
}

/**
 * Subscribes to a channel through the process's single subscriber connection.
 *
 * Subscriptions are reference-counted per channel: Redis SUBSCRIBE is sent for the first
 * listener and UNSUBSCRIBE when the last one leaves.
 *
 * @param channel - A name from {@link teamChannel} or {@link conversationChannel}.
 * @param fn - Called for each event; an exception it throws is logged, not propagated.
 * @returns An idempotent function that removes this listener.
 */
export function subscribe(channel: string, fn: Listener): () => void {
  let set = listeners.get(channel);
  if (!set) {
    set = new Set();
    listeners.set(channel, set);
    subscribed.set(channel, bounded(getSubscriber().subscribe(channel).then(() => undefined), undefined, 'subscribe'));
  }
  set.add(fn);
  let active = true;
  return () => {
    if (!active) return;
    active = false;
    const current = listeners.get(channel);
    if (!current) return;
    current.delete(fn);
    if (current.size === 0) {
      listeners.delete(channel);
      subscribed.delete(channel);
      subscriber?.unsubscribe(channel).catch((err) => console.error('[live-chat] unsubscribe failed', err));
    }
  };
}

/**
 * {@link subscribe}, then waits until Redis has acknowledged the channel's SUBSCRIBE, so an event
 * published after this resolves is delivered. A caller that reads state and then relies on the
 * channel for changes must use this one: otherwise a change in the gap is lost.
 *
 * Never rejects and waits at most one second; during a Redis outage it resolves anyway, and live
 * delivery resumes when Redis does.
 *
 * @param channel - A name from {@link teamChannel} or {@link conversationChannel}.
 * @param fn - Called for each event; an exception it throws is logged, not propagated.
 * @returns The idempotent function that removes this listener.
 */
export async function subscribeReady(channel: string, fn: Listener): Promise<() => void> {
  const unsubscribe = subscribe(channel, fn);
  await subscribed.get(channel);
  return unsubscribe;
}

/**
 * Closes the subscriber connection and forgets every listener.
 * For test teardown and graceful shutdown; idempotent, never throws.
 */
export async function closeLiveChatBus(): Promise<void> {
  listeners.clear();
  subscribed.clear();
  if (!subscriber) return;
  const conn = subscriber;
  subscriber = null;
  try {
    await conn.quit();
  } catch {
    // Already closed.
  }
}
