import { useEffect, useState } from 'react';
import { addApiErrorListener } from '@/api';
import { UnlockButton } from './UnlockButton';
import { FREE_MODELS_PAUSED_TEXT } from './free-plan-errors';

/**
 * The dashboard-wide notice for when the platform key has run out of credit: shown once any
 * request (or an agent run's final event) has returned `FREE_MODELS_PAUSED`, and kept until the
 * page reloads. The cause is ours, so it offers the one thing that works at once: the team's
 * own key.
 *
 * @returns The banner, or null until such an error arrives.
 */
export function FreeModelsPausedBanner() {
  const [paused, setPaused] = useState(false);
  useEffect(
    () =>
      addApiErrorListener((err) => {
        if (err.code === 'FREE_MODELS_PAUSED') setPaused(true);
      }),
    [],
  );
  if (!paused) return null;
  return (
    <div
      role="status"
      className="mb-5 flex flex-wrap items-center gap-3 rounded-xl border border-warn/45 bg-warn/10 px-4 py-3"
      data-testid="free-models-paused"
    >
      <p className="min-w-0 flex-1 text-[13px] text-ink">{FREE_MODELS_PAUSED_TEXT}</p>
      <UnlockButton />
    </div>
  );
}
