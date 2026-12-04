import { Link } from 'react-router-dom';
import type { PlanStatus } from '@/api';
import { Button } from '@/ui';
import { UnlockButton } from './UnlockButton';
import { UNLOCK_PATH, formatCount } from './plan-format';

/**
 * @param plan - From `GET /plan`.
 * @returns True when the month's free answers are all used and some assistant still needs them:
 *   on the free plan always, on the own-key plan only while an agent is left on the free model.
 */
export function answersUsedUp(plan: PlanStatus): boolean {
  const limit = plan.limits?.answersPerMonth;
  if (plan.plan === 'none' || limit === null || limit === undefined) return false;
  if (plan.plan === 'own_key' && plan.agentsOnFreeModel === 0) return false;
  return plan.usage.answersThisMonth >= limit;
}

/**
 * The dashboard banner at the monthly answer limit: what stopped, why, and the way forward.
 *
 * @param plan - From `GET /plan`; the limit in the words comes from it.
 * @returns The banner, or null while answers are left.
 */
export function AnswerLimitBanner({ plan }: { plan: PlanStatus }) {
  if (!answersUsedUp(plan)) return null;
  const limit = plan.limits!.answersPerMonth!;
  const head = `Free plan: ${formatCount(limit)} ${limit === 1 ? 'answer' : 'answers'} a month, all used.`;
  const ownKey = plan.plan === 'own_key';
  const n = plan.agentsOnFreeModel;
  return (
    <div
      role="status"
      className="mb-5 flex flex-wrap items-center gap-3 rounded-xl border border-warn/45 bg-warn/10 px-4 py-3"
      data-testid="answer-limit-banner"
    >
      <p className="min-w-0 flex-1 text-[13px] text-ink">
        {ownKey ? (
          <>
            {head} {formatCount(n)} {n === 1 ? 'assistant still answers' : 'assistants still answer'} on the free model. Move{' '}
            {n === 1 ? 'it' : 'them'} to a model on your key to have {n === 1 ? 'it' : 'them'} answer.
          </>
        ) : (
          <>
            {head} Your assistants on the free model stop answering until the first day of next month (UTC). To have them
            answer now, connect your own key and move them to a model on it.
          </>
        )}
      </p>
      {ownKey ? (
        <Link to={UNLOCK_PATH} data-testid="unlock-button">
          <Button variant="primary" size="sm">Move my assistants</Button>
        </Link>
      ) : (
        <UnlockButton />
      )}
    </div>
  );
}
