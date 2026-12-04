import { Fragment, useState } from 'react';
import { Link } from 'react-router-dom';
import { useAgentLeads, useDeleteLead, useUpdateLead } from '@/api';
import type { Agent, AgentLead, LeadStatus } from '@/api';
import { useAuth } from '@/auth/AuthContext';
import { ConfirmDialog } from '@/evaluations/ConfirmDialog';
import { timeAgo } from '@/lib/format';
import { Badge, Button, CopyButton, Empty, IconButton, PageSpinner, Select, TrashIcon, useToast } from '@/ui';

const STATUSES: Array<{ value: LeadStatus; label: string }> = [
  { value: 'new', label: 'New' },
  { value: 'contacted', label: 'Contacted' },
  { value: 'closed', label: 'Closed' },
];

/**
 * An agent's leads, newest first: who the visitor is, what they need, and a link to the
 * conversation that led to it. Click a row for every saved detail, including fields that
 * were removed after the lead was saved.
 */
export function AgentLeadsTab({ agent }: { agent: Agent }) {
  const { canWrite } = useAuth();
  const toast = useToast();
  const [filter, setFilter] = useState<LeadStatus | 'all'>('all');
  const [openId, setOpenId] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<AgentLead | null>(null);
  const leads = useAgentLeads(agent.id, filter === 'all' ? undefined : filter);
  const update = useUpdateLead(agent.id);
  const remove = useDeleteLead(agent.id);
  const fields = agent.leadSettings.fields;
  const rows = leads.data?.pages.flatMap((p) => p.data) ?? [];
  const newCount = leads.data?.pages[0]?.newCount ?? 0;

  if (leads.isLoading) return <PageSpinner />;
  if (leads.isError || !leads.data) return <Empty title="Couldn't load leads" description="Please try again." />;
  if (rows.length === 0 && filter === 'all') {
    return (
      <Empty
        title="No leads yet"
        description={
          agent.leadCapture
            ? 'When a visitor gives their contact details to the agent, they show up here and the team gets an email.'
            : 'Turn on Collect leads in the Settings tab. The agent then asks visitors who want a person for their contact details.'
        }
      />
    );
  }

  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center gap-3">
        <p className="text-[12.5px] text-muted">
          {newCount} new. Reply from your own email or phone, then mark the lead contacted.
        </p>
        <Select
          aria-label="Show leads"
          className="ml-auto w-40"
          value={filter}
          onChange={(e) => setFilter(e.target.value as LeadStatus | 'all')}
        >
          <option value="all">All leads</option>
          {STATUSES.map((s) => (
            <option key={s.value} value={s.value}>
              {s.label}
            </option>
          ))}
        </Select>
      </div>

      {rows.length === 0 ? (
        <p className="rounded-xl border border-dashed border-line px-4 py-5 text-center text-[12.5px] text-faint">No leads with this status.</p>
      ) : (
        <div className="overflow-x-auto rounded-xl border border-line">
          <table className="w-full text-[13px]" data-testid="agent-leads">
            <thead className="bg-elevated text-left text-[12px] text-faint">
              <tr>
                <th className="px-3 py-2 font-medium">Contact</th>
                <th className="px-3 py-2 font-medium">Name</th>
                <th className="px-3 py-2 font-medium">Needs</th>
                {fields.map((f) => (
                  <th key={f.key} className="px-3 py-2 font-medium">
                    {f.label}
                  </th>
                ))}
                <th className="px-3 py-2 font-medium">Saved</th>
                <th className="px-3 py-2 font-medium">Status</th>
                <th className="px-3 py-2 font-medium">Links</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((l) => {
                const open = openId === l.id;
                return (
                  <Fragment key={l.id}>
                    <tr className="cursor-pointer border-t border-line-soft bg-surface hover:bg-elevated" onClick={() => setOpenId(open ? null : l.id)}>
                      <td className="px-3 py-2.5" onClick={(e) => e.stopPropagation()}>
                        <div className="flex flex-col gap-0.5">
                          {l.email && <ContactLine value={l.email} />}
                          {l.phone && <ContactLine value={l.phone} />}
                        </div>
                      </td>
                      <td className="px-3 py-2.5 text-ink">{l.name ?? '—'}</td>
                      <td className="max-w-[280px] px-3 py-2.5">
                        <p className="truncate text-ink">{l.topic}</p>
                        {l.handoff && (
                          <Badge tone="warn" className="mt-1">
                            Wants a person
                          </Badge>
                        )}
                      </td>
                      {fields.map((f) => (
                        <td key={f.key} className="max-w-[180px] truncate px-3 py-2.5 text-muted">
                          {fieldValue(l, f.key) ?? '—'}
                        </td>
                      ))}
                      <td className="whitespace-nowrap px-3 py-2.5 text-muted">
                        {timeAgo(l.createdAt)}
                        <span className="block text-[11.5px] text-faint">{l.source === 'website' ? 'Website' : 'App'}</span>
                      </td>
                      <td className="px-3 py-2.5" onClick={(e) => e.stopPropagation()}>
                        <Select
                          aria-label={`Status of ${l.email ?? l.phone}`}
                          className="w-[7.5rem]"
                          value={l.status}
                          disabled={!canWrite || update.isPending}
                          onChange={async (e) => {
                            try {
                              await update.mutateAsync({ id: l.id, status: e.target.value as LeadStatus });
                            } catch (err) {
                              toast.error((err as Error).message);
                            }
                          }}
                        >
                          {STATUSES.map((s) => (
                            <option key={s.value} value={s.value}>
                              {s.label}
                            </option>
                          ))}
                        </Select>
                      </td>
                      <td className="whitespace-nowrap px-3 py-2.5" onClick={(e) => e.stopPropagation()}>
                        <div className="flex items-center gap-3">
                          {l.conversationId && (
                            <Link to={`/agents/${agent.id}/chat?conversation=${l.conversationId}`} className="text-accent hover:underline">
                              Conversation
                            </Link>
                          )}
                          {l.traceId && (
                            <Link to={`/traces/${l.traceId}`} className="text-accent hover:underline">
                              Trace
                            </Link>
                          )}
                          {canWrite && (
                            <IconButton type="button" aria-label="Delete lead" className="-my-1" onClick={() => setDeleting(l)}>
                              <TrashIcon />
                            </IconButton>
                          )}
                        </div>
                      </td>
                    </tr>
                    {open && (
                      <tr className="border-t border-line-soft bg-surface">
                        <td colSpan={6 + fields.length} className="px-4 py-3">
                          <LeadDetails lead={l} labels={new Map(fields.map((f) => [f.key, f.label]))} />
                        </td>
                      </tr>
                    )}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {leads.hasNextPage && (
        <div className="flex justify-center">
          <Button type="button" size="sm" disabled={leads.isFetchingNextPage} onClick={() => leads.fetchNextPage()}>
            {leads.isFetchingNextPage ? 'Loading…' : 'Load more'}
          </Button>
        </div>
      )}

      <ConfirmDialog
        open={deleting !== null}
        onOpenChange={(o) => !o && setDeleting(null)}
        title="Delete this lead?"
        description="It is removed for good. The conversation it came from stays."
        confirmLabel="Delete lead"
        pending={remove.isPending}
        onConfirm={async () => {
          if (!deleting) return;
          try {
            await remove.mutateAsync(deleting.id);
            toast.success('Lead deleted');
            setDeleting(null);
          } catch (err) {
            toast.error((err as Error).message);
          }
        }}
      />
    </div>
  );
}

/** A custom value the lead holds; own keys only, so a field keyed `constructor` reads no built-in. */
function fieldValue(lead: AgentLead, key: string): string | null {
  const v = Object.hasOwn(lead.details, key) ? lead.details[key] : undefined;
  return typeof v === 'string' ? v : null;
}

function ContactLine({ value }: { value: string }) {
  return (
    <span className="flex items-center gap-1.5">
      <span className="font-mono text-[12.5px] text-ink">{value}</span>
      <CopyButton value={value} />
    </span>
  );
}

/** Every saved value, labelled by the current field when it still exists, by its key otherwise. */
function LeadDetails({ lead, labels }: { lead: AgentLead; labels: Map<string, string> }) {
  const rows: Array<[string, string]> = [['Needs', lead.topic]];
  for (const [k, v] of Object.entries(lead.details)) rows.push([labels.get(k) ?? k, v]);
  return (
    <dl className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1 text-[12.5px]" data-testid="lead-details">
      {rows.map(([k, v]) => (
        <Fragment key={k}>
          <dt className="text-faint">{k}</dt>
          <dd className="whitespace-pre-wrap text-ink">{v}</dd>
        </Fragment>
      ))}
    </dl>
  );
}
