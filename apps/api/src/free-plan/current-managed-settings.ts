import type { Prisma } from '@prisma/client';
import { loadFreePlanConfig } from './free-plan.config';

/** The parts of a model and its connection that say where a call goes. */
interface CallTarget<M, C> {
  model: M;
  credential: C;
}

/**
 * Points a managed (free-plan) model at the server's current settings, read at call time: the
 * chat model's upstream id from `FREE_PLAN_CHAT_MODEL` and the connection's base URL from
 * `FREE_PLAN_BASE_URL`. So one changed value moves every team on its next call, with no
 * onboarding or setup visit (spec section 1). The stored values are display only.
 *
 * An embedding model keeps its stored upstream id: moving the embedding model means re-indexing
 * every base, a deliberate migration and never a config flip (spec section 1). Its base URL
 * still follows the setting.
 *
 * @param target - The model and the connection about to be called.
 * @returns `target` unchanged for a team's own model, or while the free plan is off (the call
 *   then fails 503 `FREE_MODELS_UNAVAILABLE` when it reads the key); else a copy with the current
 *   settings. The input is never mutated.
 */
export function withCurrentManagedSettings<
  M extends { managed: boolean; kind: string; upstreamModel: string },
  C extends { managed: boolean; config: Prisma.JsonValue },
>(target: CallTarget<M, C>): CallTarget<M, C> {
  if (!target.model.managed) return target;
  const config = loadFreePlanConfig();
  if (!config) return target;
  const stored = (target.credential.config ?? {}) as Record<string, unknown>;
  return {
    model: target.model.kind === 'chat' ? { ...target.model, upstreamModel: config.chatModel } : target.model,
    credential: { ...target.credential, config: { ...stored, base_url: config.baseUrl } as Prisma.JsonValue },
  };
}
