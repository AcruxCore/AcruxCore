import type { PlanStatus } from '@/api';
import { PROVIDER_LABELS } from '@/gateway/format';
import { UnlockButton } from './UnlockButton';
import { usageText } from './plan-format';

/**
 * The free plan at a glance, for the getting-started page.
 *
 * - `free`: answers this month, website pages, documents and spreadsheets against the server's
 *   limits, and the unlock button.
 * - `own_key`: "Own key" with the team's key, plus the page and document counts while a base is
 *   on the free embedding model, plus the answer count while any agent still
 *   runs on the free model, because those answers still count.
 * - `none`: nothing; this server has no free plan to report on.
 *
 * @param plan - From `GET /plan`; every number comes from it.
 * @returns The card, or null when there is nothing to show.
 */
export function PlanUsageCard({ plan }: { plan: PlanStatus }) {
  if (plan.plan === 'none' || !plan.limits) return null;
  const { limits, usage } = plan;
  const answers = { label: 'Answers', value: `${usageText(usage.answersThisMonth, limits.answersPerMonth)} this month` };

  if (plan.plan === 'own_key') {
    const own = plan.ownConnection;
    return (
      <section className="flex flex-col gap-2 rounded-xl border border-line bg-surface px-4 py-3.5" data-testid="plan-usage-card">
        <p className="text-[13.5px] font-medium text-ink">
          Own key{own ? ` · ${own.label} (${PROVIDER_LABELS[own.provider] ?? own.provider})` : ''}
        </p>
        {(plan.agentsOnFreeModel > 0 || plan.basesOnFreeModel > 0) && (
          <UsageRows
            rows={[
              ...(plan.agentsOnFreeModel > 0 ? [answers] : []),
              ...(plan.basesOnFreeModel > 0
                ? [
                    { label: 'Website pages', value: usageText(usage.websitePages, limits.websitePages) },
                    { label: 'Documents', value: usageText(usage.documents, limits.documents) },
                  ]
                : []),
            ]}
          />
        )}
      </section>
    );
  }

  return (
    <section className="flex flex-col gap-3 rounded-xl border border-line bg-surface px-4 py-3.5" data-testid="plan-usage-card">
      <div className="flex flex-wrap items-center gap-3">
        <div className="min-w-0 flex-1">
          <h2 className="text-[13.5px] font-medium text-ink">Free plan</h2>
          <p className="mt-0.5 text-[12.5px] text-muted">Your assistants run on our free models, within these limits.</p>
        </div>
        <UnlockButton />
      </div>
      <UsageRows
        rows={[
          answers,
          { label: 'Website pages', value: usageText(usage.websitePages, limits.websitePages) },
          { label: 'Documents', value: usageText(usage.documents, limits.documents) },
          { label: 'Spreadsheets', value: usageText(usage.spreadsheetFiles, limits.spreadsheetFiles) },
        ]}
      />
    </section>
  );
}

/** Label-and-value tiles, one per limit. */
function UsageRows({ rows }: { rows: { label: string; value: string }[] }) {
  return (
    <dl className="grid gap-2 sm:grid-cols-4">
      {rows.map((r) => (
        <div key={r.label} className="rounded-lg border border-line-soft bg-bg px-3 py-2" data-testid="plan-usage-row">
          <dt className="text-[12px] text-faint">{r.label}</dt>
          <dd className="text-[13.5px] font-medium tabular-nums text-ink">{r.value}</dd>
        </div>
      ))}
    </dl>
  );
}
