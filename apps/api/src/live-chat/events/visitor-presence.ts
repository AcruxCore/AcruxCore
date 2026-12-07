import type IORedis from 'ioredis';
import { bounded } from './bounded';
import { getQueuePrefix, getRedisConnection } from '../../evaluations/queue/connection';
import { VISITOR_KEY_PREFIX, VISITOR_ONLINE_TTL_SECONDS } from '../live-chat.types';

/**
 * Redis key of a conversation's visitor marker.
 * @param conversationId - Conversation UUID.
 * @returns The prefixed key.
 */
export function visitorKey(conversationId: string): string {
  return `${getQueuePrefix()}:${VISITOR_KEY_PREFIX}${conversationId}`;
}

/**
 * Marks the visitor online for 45 seconds. The process holding the visitor's stream calls
 * this on open and on every 15-second ping, so a closed tab expires within 45 s.
 * Never throws and resolves within one second even when Redis is down (the failure is logged).
 * @param conversationId - Conversation UUID.
 * @param connection - Redis connection; defaults to the shared one. Only tests pass another.
 */
export async function markVisitorOnline(
  conversationId: string,
  connection: IORedis = getRedisConnection(),
): Promise<void> {
  await bounded(
    connection.set(visitorKey(conversationId), '1', 'EX', VISITOR_ONLINE_TTL_SECONDS).then(() => undefined),
    undefined,
    'markVisitorOnline',
  );
}

/**
 * Whether the visitor's marker is still alive.
 * Gives up after one second and answers `true`: an unknown visitor counts as online, so the
 * sweep never ends a waiting chat because Redis was slow or down.
 * @param conversationId - Conversation UUID.
 * @param connection - Redis connection; defaults to the shared one. Only tests pass another.
 * @returns False only when Redis answered that the marker is absent.
 */
export async function isVisitorOnline(
  conversationId: string,
  connection: IORedis = getRedisConnection(),
): Promise<boolean> {
  return bounded(
    connection.exists(visitorKey(conversationId)).then((n) => n === 1),
    true,
    'isVisitorOnline',
  );
}
