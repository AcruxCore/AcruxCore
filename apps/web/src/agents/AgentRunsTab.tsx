import { Fragment, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useAgentRuns } from '@/api';
import type { Agent } from '@/api';
import { timeAgo } from '@/lib/format';
import { Badge, Button, Empty, PageSpinner } from '@/ui';
import { formatCost, runStatusView } from './agent-format';
import { RunSteps } from './RunSteps';

/** Every run of an agent, newest first; click a row for its message, answer and steps. */
export function AgentRunsTab({ agent }: { agent: Agent }) {
  const [page, setPage] = useState(1);
  const [openId, setOpenId] = useState<string | null>(null);
  const runs = useAgentRuns(agent.id, page);
  const searchTools = useMemo(() => new Map(agent.knowledgeBases.map((k) => [k.toolName, k.name])), [agent.knowledgeBases]);

  if (runs.isLoading) return <PageSpinner />;
  if (runs.isError || !runs.data) return <Empty title="Couldn't load runs" description="Please try again." />;
  if (runs.data.total === 0) {
    return <Empty title="No runs yet" description="Chat with the agent, call it from the SDK, or run it in an experiment." />;
  }
  const pages = Math.max(1, Math.ceil(runs.data.total / runs.data.limit));

  return (
    <div className="flex flex-col gap-3">
      <div className="overflow-x-auto rounded-xl border border-line">
        <table className="w-full text-[13px]" data-testid="agent-runs">
          <thead className="bg-elevated text-left text-[12px] text-faint">
            <tr>
              <th className="px-4 py-2 font-medium">Status</th>
              <th className="px-4 py-2 font-medium">Message</th>
              <th className="px-4 py-2 font-medium">Source</th>
              <th className="px-4 py-2 text-right font-medium">Steps</th>
              <th className="px-4 py-2 text-right font-medium">Tokens</th>
              <th className="px-4 py-2 text-right font-medium">Cost</th>
              <th className="px-4 py-2 font-medium">Started</th>
              <th className="px-4 py-2 font-medium">Trace</th>
            </tr>
          </thead>
          <tbody>
            {runs.data.data.map((r) => {
              const status = runStatusView(r.status);
              const open = openId === r.id;
              return (
                <Fragment key={r.id}>
                  <tr
                    className="cursor-pointer border-t border-line-soft bg-surface hover:bg-elevated"
                    onClick={() => setOpenId(open ? null : r.id)}
                  >
                    <td className="px-4 py-2.5">
                      <Badge tone={status.tone}>{status.label}</Badge>
                    </td>
                    <td className="max-w-[280px] truncate px-4 py-2.5 text-ink">{r.input.message ?? '—'}</td>
                    <td className="px-4 py-2.5 text-muted">{r.source}</td>
                    <td className="px-4 py-2.5 text-right tabular-nums">{r.stepCount}</td>
                    <td className="px-4 py-2.5 text-right tabular-nums">{r.totalTokens ?? '—'}</td>
                    <td className="px-4 py-2.5 text-right tabular-nums">{formatCost(r.costUsd)}</td>
                    <td className="whitespace-nowrap px-4 py-2.5 text-muted">{timeAgo(r.startedAt)}</td>
                    <td className="px-4 py-2.5">
                      {r.traceId ? (
                        <Link to={`/traces/${r.traceId}`} className="text-accent hover:underline" onClick={(e) => e.stopPropagation()}>
                          Open
                        </Link>
                      ) : (
                        '—'
                      )}
                    </td>
                  </tr>
                  {open && (
                    <tr className="border-t border-line-soft bg-surface">
                      <td colSpan={8} className="px-4 py-3">
                        <div className="flex flex-col gap-2">
                          {r.output && <p className="whitespace-pre-wrap text-[13px] text-ink">{r.output}</p>}
                          {r.error && (
                            <p className="text-[12.5px] text-danger">
                              {r.error.code}: {r.error.message}
                            </p>
                          )}
                          <RunSteps steps={r.steps} searchTools={searchTools} defaultOpen />
                        </div>
                      </td>
                    </tr>
                  )}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      </div>
      {pages > 1 && (
        <div className="flex items-center gap-2 text-[12.5px] text-muted">
          <Button size="sm" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>
            Previous
          </Button>
          <span>
            Page {page} of {pages}
          </span>
          <Button size="sm" disabled={page >= pages} onClick={() => setPage((p) => p + 1)}>
            Next
          </Button>
        </div>
      )}
    </div>
  );
}
