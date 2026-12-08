import { Link } from 'react-router-dom';
import type { ReactNode } from 'react';
import type { BaseLimits, PlanStatus } from '@/api';
import { PROVIDER_LABELS } from '@/gateway/format';
import { UnlockButton } from './UnlockButton';
import { UNLOCK_PATH, formatCount, formatMb, usageText } from './plan-format';

/** Where the self-hosting guide lists the free-plan settings. */
const SELF_HOSTING_GUIDE = 'https://docs.acruxcore.com/docs/getting-started/self-host-with-docker#free-plan-settings-optional';

export interface PlanLimitsSectionProps {
  /** From `GET /plan`; every number on the section comes from it. */
  plan: PlanStatus;
  /** Owners and admins also see how to turn free models on, and the move-assistants link. */
  canManageTeam: boolean;
}

/**
 * Team settings' "Plan and limits": the numbers that apply to this team, for every member.
 *
 * - Free plan: each free limit with this month's usage, the refresh rule, what is locked, and
 *   the unlock button.
 * - Own key: "Your own key" and the key, plus the page and document counts while a base is on
 *   the free embedding model (FAQ Q27), plus the answer count while an agent
 *   still runs on the free model.
 * - No free models on this server: says so, and tells an owner or admin which setting turns
 *   them on.
 * - Every plan: the limits every team has.
 */
export function PlanLimitsSection({ plan, canManageTeam }: PlanLimitsSectionProps) {
  return (
    <section className="rounded-xl border border-line bg-surface" aria-labelledby="plan-limits-heading" data-testid="plan-limits">
      <div className="border-b border-line-soft p-4">
        <h2 id="plan-limits-heading" className="text-[14px] font-semibold text-ink">Plan and limits</h2>
        <p className="mt-0.5 text-[12.5px] text-muted">The limits that apply to this team.</p>
      </div>
      <div className="flex flex-col gap-4 p-4">
        {plan.plan === 'free' && <FreePlan plan={plan} />}
        {plan.plan === 'own_key' && <OwnKey plan={plan} canManageTeam={canManageTeam} />}
        {plan.plan === 'none' && (
          <div className="flex flex-col gap-1 text-[13px]">
            <p className="text-ink">This server has no free models. Every model uses your own provider key.</p>
            {canManageTeam && (
              <p className="text-muted" data-testid="plan-none-admin">
                To offer free models, set <code className="font-mono text-ink">PLATFORM_OPENROUTER_API_KEY</code> (see the{' '}
                <a href={SELF_HOSTING_GUIDE} target="_blank" rel="noreferrer" className="text-accent hover:underline">
                  self-hosting guide
                </a>
                ).
              </p>
            )}
          </div>
        )}
        <BaseLimitsTable limits={plan.baseLimits} />
      </div>
    </section>
  );
}

function FreePlan({ plan }: { plan: PlanStatus }) {
  const limits = plan.limits!;
  const { usage } = plan;
  return (
    <div className="flex flex-col gap-3">
      <p className="text-[13px] text-ink">
        <span className="font-medium">Free plan.</span> Your assistants run on our free models, within these limits.
      </p>
      <LimitTable
        rows={[
          ['Answers this month', usageText(usage.answersThisMonth, limits.answersPerMonth)],
          ['Website pages', usageText(usage.websitePages, limits.websitePages)],
          ['Documents', usageText(usage.documents, limits.documents)],
          ['Pages per PDF', limits.pdfPages === null ? 'No limit' : `Up to ${formatCount(limits.pdfPages)}`],
          ['Spreadsheets', usageText(usage.spreadsheetFiles, limits.spreadsheetFiles)],
          ['Spreadsheet space', usageText(usage.spreadsheetBytes, limits.spreadsheetBytes, formatMb)],
        ]}
      />
      <ul className="flex list-disc flex-col gap-1 pl-5 text-[12.5px] text-muted">
        <li>Answers start again from 0 on the first day of each month (UTC).</li>
        <li>Websites refresh weekly or when you click. Daily refresh needs a knowledge base on your own embedding model.</li>
        <li>Rerank, decision models and other chat models need your own key.</li>
      </ul>
      <div>
        <UnlockButton />
      </div>
    </div>
  );
}

function OwnKey({ plan, canManageTeam }: { plan: PlanStatus; canManageTeam: boolean }) {
  const own = plan.ownConnection;
  const answersLimit = plan.limits?.answersPerMonth ?? null;
  const n = plan.agentsOnFreeModel;
  const k = plan.basesOnFreeModel;
  return (
    <div className="flex flex-col gap-2 text-[13px]">
      <p className="text-ink">
        <span className="font-medium">Your own key</span>
        {own && (
          <>
            : {own.label} ({PROVIDER_LABELS[own.provider] ?? own.provider})
          </>
        )}
        .
      </p>
      {n > 0 && (
        <div className="flex flex-col gap-2" data-testid="plan-free-answers">
          <p className="text-muted">
            {n === 1 ? '1 assistant still answers' : `${formatCount(n)} assistants still answer`} on our free model, so its
            answers count toward the free limit:{' '}
            <span className="tabular-nums text-ink">{usageText(plan.usage.answersThisMonth, answersLimit)}</span> this month.
          </p>
          {canManageTeam && (
            <Link to={UNLOCK_PATH} className="text-accent hover:underline">
              Move my assistants to my own model
            </Link>
          )}
        </div>
      )}
      {k > 0 && (
        <div className="flex flex-col gap-2" data-testid="plan-free-bases">
          <p className="text-muted">
            {k === 1 ? '1 knowledge base still embeds' : `${formatCount(k)} knowledge bases still embed`} on our free model, so{' '}
            {k === 1 ? 'its' : 'their'} pages and documents count toward the free limits:{' '}
            <span className="tabular-nums text-ink">{usageText(plan.usage.websitePages, plan.limits?.websitePages ?? null)}</span> pages,{' '}
            <span className="tabular-nums text-ink">{usageText(plan.usage.documents, plan.limits?.documents ?? null)}</span> documents.
          </p>
          {canManageTeam && (
            <Link to={UNLOCK_PATH} className="text-accent hover:underline">
              Move my knowledge bases
            </Link>
          )}
        </div>
      )}
    </div>
  );
}

function BaseLimitsTable({ limits }: { limits: BaseLimits }) {
  return (
    <div className="flex flex-col gap-2 border-t border-line-soft pt-4" data-testid="plan-base-limits">
      <h3 className="text-[13px] font-medium text-ink">Limits for every team</h3>
      <LimitTable
        rows={[
          ['Pages per website', formatCount(limits.sitemapPages)],
          ['Files per upload', `${formatCount(limits.filesPerUpload)}, up to ${formatMb(limits.fileBytes)} each`],
          ['Pages per PDF', `Up to ${formatCount(limits.pdfPages)}`],
          ['Per spreadsheet base', `${formatCount(limits.tableFiles)} tables, ${formatMb(limits.tablesBytes)} in total`],
        ]}
      />
    </div>
  );
}

/** Two-column label and value rows. */
function LimitTable({ rows }: { rows: [string, ReactNode][] }) {
  return (
    <dl className="divide-y divide-line-soft overflow-hidden rounded-lg border border-line-soft text-[13px]">
      {rows.map(([label, value]) => (
        <div key={label} className="flex items-center gap-3 px-3 py-2">
          <dt className="flex-1 text-muted">{label}</dt>
          <dd className="tabular-nums text-ink">{value}</dd>
        </div>
      ))}
    </dl>
  );
}
