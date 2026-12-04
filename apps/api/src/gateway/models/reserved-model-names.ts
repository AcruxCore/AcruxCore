import { ValidationError } from '../../shared/errors';
import { MANAGED_CHAT_MODEL_NAME, MANAGED_EMBEDDING_MODEL_NAME } from '../../free-plan/ensure-managed-models';

/** Public names only the free plan's managed models may carry. */
const RESERVED_MODEL_NAMES: ReadonlySet<string> = new Set([MANAGED_CHAT_MODEL_NAME, MANAGED_EMBEDDING_MODEL_NAME]);

/**
 * Refuses a team's own model named like a free model. Onboarding creates `free-chat` and
 * `free-embedding` for every team, so an own model under either name would collide with them
 * (a 500 on the next onboarding, or on this save when they exist). Checked whether or not the
 * platform key is set, so turning it on later never meets a taken name.
 *
 * @param publicName - The name a create or rename asks for.
 * @throws {ValidationError} 400 when the name is reserved.
 */
export function assertModelNameNotReserved(publicName: string): void {
  if (RESERVED_MODEL_NAMES.has(publicName)) throw new ValidationError('This name is reserved for the free models.');
}
