// Concrete file, not the `../../notifications` barrel: that barrel re-exports
// `notificationsRouter` and would pull Express into apps/worker's graph.
import { notify } from '../../notifications/notify';
import { appLink } from '../../email';
import { BudgetsRepository } from './budgets.repository';
import { budgetPeriodKey, type BudgetCrossing } from './thresholds';
import type { Budget } from './budgets.types';

/**
 * One budget alert a single spend transition crossed.
 *
 * Four things produce these: a chat call's reservation, its reconciliation, a *rejected*
 * reservation, and a charge with no reservation (embeddings, rerank, decisions). All of
 * them feed {@link notifyBudgetCrossings} once their write has settled.
 */
export interface BudgetCrossingRecord {
  /** The budget row after its lazy period reset. */
  budget: Budget;
  crossing: BudgetCrossing;
  /** `spend_usd` right after the increment that crossed, for the email. */
  spendUsd: number;
}

/**
 * Mails the owners and admins about each budget alert one request crossed.
 *
 * Call it **after** the money write commits, never inside a transaction: a rolled-back
 * request must not have sent an alert, and an email enqueue has no business holding a
 * database transaction open.
 *
 * **Never rejects.** `notify()` swallows its own failures, but the two name lookups
 * around it do not, and the streaming chat caller reads *any* rejection from this point
 * on as "the ledger row was never written" and credits the reservation back a second
 * time (issue #488). Every iteration is therefore guarded and only logs.
 *
 * @param crossings - One entry per (budget, alert) the increment produced; may be empty.
 * @param teamId - Team the budgets belong to.
 * @param contributingSource - Set when the spend was made for an internal caller (an
 *   online-eval judge run, say), so the `budget_exhausted` email can name it.
 * @param repo - Budgets data access, for the key and team names in the email.
 */
export async function notifyBudgetCrossings(
  crossings: BudgetCrossingRecord[],
  teamId: string,
  contributingSource?: string,
  repo: BudgetsRepository = new BudgetsRepository(),
): Promise<void> {
  for (const { budget, crossing, spendUsd } of crossings) {
    try {
      const keyName = budget.virtualKeyId ? await repo.findVirtualKeyName(budget.virtualKeyId, teamId) : null;
      const scopeLabel = budget.virtualKeyId ? `Virtual key "${keyName ?? 'unknown'}"` : 'Team-wide';
      const teamName = await repo.findTeamName(teamId);
      const props = {
        teamName: teamName ?? 'your team',
        scopeLabel,
        period: budget.period as string,
        limitUsd: Number(budget.limitUsd),
        spendUsd,
        budgetsUrl: appLink('/gateway/budgets'),
        contributingSource,
      };

      await notify({
        teamId,
        // Spend is a billing concern, and editors/viewers cannot change a budget.
        category: 'budget_alerts',
        audience: { roles: ['owner', 'admin'] },
        // Two requests crossing simultaneously derive the same key and BullMQ keeps one
        // job. The period component means the next period legitimately alerts again.
        dedupeKey: `budget:${budget.id}:${budgetPeriodKey(budget.resetsAt)}:${crossing}`,
        // Built per branch rather than with a ternary on `type`: the payload is a
        // discriminated union, and a union-typed `type` cannot be correlated with `props`.
        payload: crossing === 'threshold' ? { type: 'budget_threshold', props } : { type: 'budget_exhausted', props },
      });
    } catch (err) {
      // The spend itself is recorded correctly either way; a missing alert email is much
      // the smaller failure.
      console.error('[budget alert] failed to enqueue', { budgetId: budget.id, crossing }, err);
    }
  }
}
