import type { PlanStatus } from '@/api';
import { formatCount } from './plan-format';

/**
 * How a model picker names the free embedding model, so a user sees that every base on it shares
 * one page pool and that a model on their own key has none.
 *
 * @param publicName - The model's public name, e.g. `free-embedding`.
 * @param plan - From `GET /plan`; null while it loads.
 * @returns `free-embedding · Free (200 pages shared, 140 left)`; `free-embedding · Free` when the
 *   page limit is off or the plan has not loaded; the bare name on a server without free models.
 */
export function freeEmbeddingLabel(publicName: string, plan: PlanStatus | null): string {
  if (plan?.plan === 'none') return publicName;
  const limit = plan?.limits?.websitePages;
  if (!plan || limit === null || limit === undefined) return `${publicName} · Free`;
  const left = Math.max(0, limit - plan.usage.websitePages);
  return `${publicName} · Free (${formatCount(limit)} pages shared, ${formatCount(left)} left)`;
}
