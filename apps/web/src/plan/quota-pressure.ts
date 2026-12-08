import type { PlanStatus } from '@/api';

/** How close a team is to a free limit: `none` (nothing on the free models), `calm`, or `near`. */
export type QuotaPressure = 'none' | 'calm' | 'near';

/** The share of a limit at which the End limited quota button starts to pulse. */
export const NEAR_LIMIT_SHARE = 0.8;

/**
 * Whether the End limited quota button shows, and whether it pulses.
 *
 * @param plan - From `GET /plan`.
 * @returns `none` on a server without free models, or for an own-key team with no assistant and
 *   no base left on the free models (nothing is limited, so there is no quota to end). `near` when
 *   any limit that still applies is used to 80% or more: answers while an assistant is on the free
 *   chat model, pages and documents while a base is on the free embedding model, and spreadsheets
 *   on the free plan only (a working key lifts that limit). Else `calm`. A null limit never counts.
 */
export function quotaPressure(plan: PlanStatus): QuotaPressure {
  if (plan.plan === 'none' || plan.limits === null) return 'none';
  const free = plan.plan === 'free';
  if (!free && plan.agentsOnFreeModel === 0 && plan.basesOnFreeModel === 0) return 'none';
  const { limits, usage } = plan;
  const checks: Array<[number, number | null, boolean]> = [
    [usage.answersThisMonth, limits.answersPerMonth, free || plan.agentsOnFreeModel > 0],
    [usage.websitePages, limits.websitePages, free || plan.basesOnFreeModel > 0],
    [usage.documents, limits.documents, free || plan.basesOnFreeModel > 0],
    [usage.spreadsheetFiles, limits.spreadsheetFiles, free],
    [usage.spreadsheetBytes, limits.spreadsheetBytes, free],
  ];
  const near = checks.some(([used, limit, applies]) => applies && limit !== null && used >= NEAR_LIMIT_SHARE * limit);
  return near ? 'near' : 'calm';
}
