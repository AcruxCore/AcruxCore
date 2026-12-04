import { loadFreePlanConfig } from './free-plan.config';
import { FreePlanRepository } from './free-plan.repository';

/** Public name of the managed chat model; `free-chat-2`… when a team already has its own. */
export const MANAGED_CHAT_MODEL_NAME = 'free-chat';

/** Public name of the managed embedding model; `free-embedding-2`… when a team already has its own. */
export const MANAGED_EMBEDDING_MODEL_NAME = 'free-embedding';

/** Label of the managed connection, as Connections shows it. */
export const MANAGED_CONNECTION_LABEL = 'Free models';

/** Stands in for the key's last four characters on the managed connection, which stores no key. */
export const MANAGED_KEY_LAST_FOUR = 'free';

/**
 * USD per 1M tokens on the managed models (OpenRouter's prices for the default upstream models),
 * so every free call is costed in Usage and traces like any other.
 */
const MANAGED_PRICES = {
  chat: { inputPricePerM: 0.09, outputPricePerM: 0.18 },
  embedding: { inputPricePerM: 0.02, outputPricePerM: null },
} as const;

const repo = new FreePlanRepository();

/**
 * Gives a team the free plan's managed connection and its two managed models, or brings them up
 * to date. Idempotent and safe to call concurrently; called at sign-up and whenever onboarding
 * loads, so teams created before the free plan (or before the key was set) get them too.
 *
 * On every call the connection's base URL follows `FREE_PLAN_BASE_URL` and the chat model's
 * upstream follows `FREE_PLAN_CHAT_MODEL`. The embedding model's upstream is set once and never
 * changed here: a base's vectors only match the model that made them, so moving it is a
 * re-index migration, not a config flip.
 *
 * @param teamId - The team to seed.
 * @param ownerUserId - The team owner's user id, recorded as the rows' creator.
 * @returns Nothing; a no-op when `PLATFORM_OPENROUTER_API_KEY` is unset.
 * @throws If the database write fails; callers on the sign-up path catch and log it.
 */
export async function ensureManagedModels(teamId: string, ownerUserId: string): Promise<void> {
  const config = loadFreePlanConfig();
  if (!config) return;
  await repo.upsertManagedRows({
    teamId,
    createdBy: ownerUserId,
    label: MANAGED_CONNECTION_LABEL,
    keyLastFour: MANAGED_KEY_LAST_FOUR,
    baseUrl: config.baseUrl,
    models: [
      {
        kind: 'chat',
        publicName: MANAGED_CHAT_MODEL_NAME,
        upstreamModel: config.chatModel,
        followUpstream: true,
        ...MANAGED_PRICES.chat,
      },
      {
        kind: 'embedding',
        publicName: MANAGED_EMBEDDING_MODEL_NAME,
        upstreamModel: config.embeddingModel,
        followUpstream: false,
        ...MANAGED_PRICES.embedding,
      },
    ],
  });
}

/**
 * {@link ensureManagedModels} for a caller that knows only the team, such as onboarding, where
 * the signed-in member may not be the owner.
 *
 * @param teamId - The team to seed.
 * @returns Nothing; a no-op when the platform key is unset or the team has no owner.
 * @throws If the database write fails.
 */
export async function ensureManagedModelsForTeam(teamId: string): Promise<void> {
  if (!loadFreePlanConfig()) return;
  const owner = await repo.findOwnerUserId(teamId);
  if (owner) await ensureManagedModels(teamId, owner);
}
