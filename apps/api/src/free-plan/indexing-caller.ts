import type { Request } from 'express';
import type { GatewayCallContext } from '../gateway/completions/completions.types';
import { ForbiddenError } from '../shared/errors';
import { isDashboardSession, isVerifiedDashboardSession } from './dashboard-origin';
import { assertFreeModelAllowed } from './free-model-guard';
import { FreePlanRepository } from './free-plan.repository';

/** The indexing refusal for a team that already unlocked: only the dashboard indexes on our model. */
export const UNLOCKED_INDEXING_MESSAGE =
  'This knowledge base uses the free embedding model, so only the dashboard can add to it. Add content from the dashboard, or use a knowledge base on an embedding model of your own.';

const repo = new FreePlanRepository();

/**
 * Who asked for knowledge-base indexing work (create, upload, push, chunk edit, re-ingest,
 * sitemap, crawl): `{ freeModelOrigin: 'indexing' }` when that caller may spend the free plan's
 * managed embedding model, otherwise fields that only word the refusal. Services pass it to the
 * embedding call and check it before they store or queue anything.
 */
export type IndexingCaller = Pick<GatewayCallContext, 'freeModelOrigin' | 'unverifiedEmail'> & {
  /**
   * True for an API-key or virtual-key caller whose team has a verified key of its own. It grants
   * nothing: the refusal then says to add content from the dashboard instead of to unlock.
   */
  teamUnlocked?: true;
};

/**
 * A caller allowed to index on a managed model: a verified dashboard session, the website setup
 * (which itself requires one), or a worker job that such a caller queued (ingest jobs and the
 * crawls a saved sitemap schedules).
 */
export const ALLOWED_INDEXING_CALLER: IndexingCaller = Object.freeze({ freeModelOrigin: 'indexing' });

/**
 * Decides indexing rights from how the request authenticated, never from a header (spec
 * section 2): only a verified dashboard session may index on our embedding key; an API key or
 * virtual key may not.
 *
 * @param req - A request that passed `requireAnyAuth`.
 * @returns {@link ALLOWED_INDEXING_CALLER} for a verified dashboard session; `{ unverifiedEmail: true }`
 *   for a session whose email is not verified (refused, asking to verify); for an API key or
 *   virtual key, `{ teamUnlocked: true }` when its team has a verified key of its own, else `{}`.
 */
export async function indexingCallerOf(req: Request): Promise<IndexingCaller> {
  if (isVerifiedDashboardSession(req)) return ALLOWED_INDEXING_CALLER;
  if (isDashboardSession(req)) return { unverifiedEmail: true };
  return (await repo.findOwnVerifiedConnection(req.teamId!)) ? { teamUnlocked: true } : {};
}

/**
 * Refuses indexing work on a base whose embedding model is managed when the caller may not use
 * it. Call it before anything is stored or queued, so a refused request changes nothing.
 *
 * @param caller - From {@link indexingCallerOf}, or {@link ALLOWED_INDEXING_CALLER} for trusted callers.
 * @param embeddingModel - The base's (or the requested) embedding model; null for a tables base,
 *   which embeds nothing and is never refused.
 * @throws {ForbiddenError} 403 `FREE_MODEL_NOT_ALLOWED` when the model is managed and the caller
 *   is not allowed; worded {@link UNLOCKED_INDEXING_MESSAGE} for a team that already unlocked.
 */
export function assertMayIndex(caller: IndexingCaller, embeddingModel: { managed: boolean } | null): void {
  if (!embeddingModel) return;
  try {
    assertFreeModelAllowed(caller, embeddingModel);
  } catch (err) {
    if (caller.teamUnlocked) throw new ForbiddenError('FREE_MODEL_NOT_ALLOWED', UNLOCKED_INDEXING_MESSAGE);
    throw err;
  }
}
