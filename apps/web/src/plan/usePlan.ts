import { useQuery } from '@tanstack/react-query';
import { getPlan, keys } from '@/api';
import type { PlanStatus } from '@/api';

/** What {@link usePlan} returns. */
export interface UsePlan {
  /** The team's plan; null until it loads, and when the request failed. */
  plan: PlanStatus | null;
  /** True until the first answer (or failure) arrives; a page that branches on the plan waits for it. */
  loading: boolean;
  /** Reads the plan again, for a screen that just changed something the plan counts. */
  refresh: () => void;
}

/**
 * The team's plan, limits and usage from `GET /plan`, shared by every screen that shows a
 * limit or a lock. Any successful mutation marks it stale (see `queryClient`), so a new key or
 * a deleted base shows on the next render that reads it.
 *
 * @returns The plan, or null while it loads or after it failed (a lock never shows on a guess).
 */
export function usePlan(): UsePlan {
  const query = useQuery({ queryKey: keys.plan, queryFn: getPlan });
  return { plan: query.data ?? null, loading: query.isLoading, refresh: () => void query.refetch() };
}
