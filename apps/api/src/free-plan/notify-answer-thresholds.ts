// Concrete files, not the barrels: this runs inside the agent runner, which apps/worker imports.
import { appLink } from '../email/email.service';
import { notify } from '../notifications/notify';
import { loadFreePlanConfig } from './free-plan.config';
import { FreePlanRepository } from './free-plan.repository';
import { utcMonthStart } from './utc-month-start';

/** Share of the monthly answers at which the warning email goes out. */
export const ANSWER_WARNING_SHARE = 0.8;

/**
 * Mails the team's owners and admins when a free answer takes the month to 80% of the limit,
 * and again when it reaches 100%.
 *
 * Call it after a free run's row is final. The dedupe key holds the UTC month and the
 * threshold, so concurrent runs and later answers in the same month send each mail once, and
 * the next month alerts again. **Never rejects**: a missing email must not fail the answer
 * that triggered it, so every failure is logged and swallowed.
 *
 * @param teamId - The team whose run just finished.
 * @param now - The current time; only tests pass it.
 */
export async function notifyAnswerThresholds(teamId: string, now: Date = new Date()): Promise<void> {
  try {
    const limit = loadFreePlanConfig()?.limits.answersPerMonth;
    if (limit === null || limit === undefined || limit <= 0) return;
    const repo = new FreePlanRepository();
    const used = await repo.countFreeAnswersSince(teamId, utcMonthStart(now));
    const threshold = used >= limit ? 100 : used >= limit * ANSWER_WARNING_SHARE ? 80 : null;
    if (threshold === null) return;
    const teamName = await repo.findTeamName(teamId);
    await notify({
      teamId,
      category: 'budget_alerts',
      audience: { roles: ['owner', 'admin'] },
      dedupeKey: `free-answers:${teamId}:${now.toISOString().slice(0, 7)}:${threshold}`,
      payload: {
        type: 'free_plan_limit',
        props: { teamName: teamName ?? 'your team', used, limit, kind: 'answers', unlockUrl: appLink('/unlock') },
      },
    });
  } catch (err) {
    console.error('[free-plan] failed to send the answer-limit email', { teamId }, err);
  }
}
