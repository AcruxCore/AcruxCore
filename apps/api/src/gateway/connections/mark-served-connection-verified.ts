import { ConnectionsRepository } from './connections.repository';

/**
 * Records that a provider call on a team's own connection just succeeded, so its key works:
 * an untested connection becomes verified, which is what lets a team leave the free plan. Used
 * by the embedding and rerank calls, so a key that serves only those models is verified too.
 *
 * Awaited rather than fired and forgotten, so no write is still running after the request ends;
 * it costs one conditional update, and only while the connection is still untested.
 *
 * @param repo - The connections repository.
 * @param credential - The connection that served the call. A managed connection, or one already
 *   verified, writes nothing.
 * @returns Resolves once recorded. Never rejects: a failed write is logged, and the next
 *   successful call tries again.
 */
export async function markServedConnectionVerified(
  repo: ConnectionsRepository,
  credential: { id: string; managed: boolean; verifiedAt: Date | null },
): Promise<void> {
  if (credential.managed || credential.verifiedAt !== null) return;
  try {
    await repo.markVerifiedIfUnset(credential.id);
  } catch (err) {
    console.error('[connection verify] failed to record a verified key', { connectionId: credential.id }, err);
  }
}
