import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { addApiErrorListener } from '@/api';
import type { PlanStatus } from '@/api';
import { UNLOCK_PATH } from './plan-format';
import { quotaPressure } from './quota-pressure';

/** The one label every way out of a free limit uses. */
export const END_QUOTA_LABEL = 'End limited quota';

/**
 * The top bar's End limited quota link to Credentials, shown while anything runs on the free
 * models. It stays still until a limit that still applies is 80% used, or the free models are
 * paused (`FREE_MODELS_PAUSED`), and then pulses, except for a user whose system asks for less
 * motion.
 *
 * @param plan - From `GET /plan`; null while it loads, when nothing shows.
 * @returns The link, or null when there is no quota to end.
 */
export function EndQuotaButton({ plan }: { plan: PlanStatus | null }) {
  const [paused, setPaused] = useState(false);
  useEffect(
    () =>
      addApiErrorListener((err) => {
        if (err.code === 'FREE_MODELS_PAUSED') setPaused(true);
      }),
    [],
  );
  if (!plan) return null;
  const pressure = quotaPressure(plan);
  if (pressure === 'none') return null;
  const pulse = pressure === 'near' || paused;
  return (
    <Link
      to={UNLOCK_PATH}
      data-testid="end-quota"
      data-pulse={String(pulse)}
      className={`rounded-md border px-2.5 py-1.5 text-[12px] font-medium transition-colors ${
        pulse ? 'border-warn bg-warn/15 text-ink motion-safe:animate-pulse' : 'border-warn/45 text-ink hover:border-warn'
      }`}
    >
      {END_QUOTA_LABEL}
    </Link>
  );
}
