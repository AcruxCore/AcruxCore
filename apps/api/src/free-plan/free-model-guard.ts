import { ForbiddenError } from '../shared/errors';
import type { GatewayCallContext } from '../gateway/completions/completions.types';

/** The refusal's message: it names where free models work and the unlock button's wording. */
export const FREE_MODEL_NOT_ALLOWED_MESSAGE =
  'Free models work only in the dashboard and the website widget. Click End limited quota in the dashboard and add your own key to call models from code.';

/** The refusal's message for a signed-in user whose email is not verified: verifying lets the call through. */
export const VERIFY_EMAIL_FOR_FREE_MODELS_MESSAGE = 'Verify your email address to use the free models.';

/** The context fields the free-plan checks read. */
type FreeModelCaller = Pick<GatewayCallContext, 'freeModelOrigin' | 'unverifiedEmail'>;

/** @returns The 403 every refused managed call answers with, worded for who asked. */
function freeModelRefusal(ctx: FreeModelCaller): ForbiddenError {
  return new ForbiddenError('FREE_MODEL_NOT_ALLOWED', ctx.unverifiedEmail ? VERIFY_EMAIL_FOR_FREE_MODELS_MESSAGE : FREE_MODEL_NOT_ALLOWED_MESSAGE);
}

/**
 * Applies the free plan's origin rule to a resolved chat chain: our platform key may serve only
 * calls the dashboard, the widget or indexing started, so it never becomes a free LLM API. The
 * `agent-run` origin is for embeddings only and is refused here.
 *
 * A managed **primary** without an origin is refused, since the caller asked for it by name.
 * A managed **fallback** is always removed, origin or not: the chain is the team's own setup, and
 * the spec refuses a managed model as any model's fallback target.
 *
 * @param ctx - The call context; `freeModelOrigin` decides, `unverifiedEmail` words the refusal.
 * @param deployments - The resolved chain, primary first. May be empty (returned as is).
 * @returns The chain without managed fallbacks; the primary is always still first.
 * @throws {ForbiddenError} 403 `FREE_MODEL_NOT_ALLOWED` when the primary is managed and
 *   `ctx.freeModelOrigin` is unset or `agent-run`.
 */
export function scopeDeploymentsToFreePlan<T extends { model: { managed: boolean } }>(
  ctx: FreeModelCaller,
  deployments: T[],
): T[] {
  const [primary, ...fallbacks] = deployments;
  if (!primary) return deployments;
  assertFreeModelAllowed(ctx, primary.model);
  return [primary, ...fallbacks.filter((d) => !d.model.managed)];
}

/**
 * The same origin rule for one model: an agent run's chat model checked before the run is
 * written, or indexing work on a base's embedding model.
 *
 * @param ctx - The call context; `freeModelOrigin` decides, `unverifiedEmail` words the refusal.
 * @param model - The model about to be called.
 * @throws {ForbiddenError} 403 `FREE_MODEL_NOT_ALLOWED` when the model is managed and
 *   `ctx.freeModelOrigin` is unset or `agent-run` (which admits a query embedding only).
 */
export function assertFreeModelAllowed(ctx: FreeModelCaller, model: { managed: boolean }): void {
  if (model.managed && (!ctx.freeModelOrigin || ctx.freeModelOrigin === 'agent-run')) throw freeModelRefusal(ctx);
}

/**
 * The origin rule for an embedding call. Any origin admits the managed embedding model,
 * `agent-run` included: an agent's knowledge search embeds one short query, and the vector never
 * leaves the server, so it is no free model API (phase-6 FAQ Q22).
 *
 * @param ctx - The call context; `freeModelOrigin` decides, `unverifiedEmail` words the refusal.
 * @param model - The embedding model about to be called.
 * @throws {ForbiddenError} 403 `FREE_MODEL_NOT_ALLOWED` when the model is managed and
 *   `ctx.freeModelOrigin` is unset.
 */
export function assertFreeEmbeddingAllowed(ctx: FreeModelCaller, model: { managed: boolean }): void {
  if (model.managed && !ctx.freeModelOrigin) throw freeModelRefusal(ctx);
}
