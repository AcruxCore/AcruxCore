import { useState } from 'react';
import type { ProviderConnection } from '@/api';
import { useConnections, useDeleteConnection, useVerifyConnection, ApiError } from '@/api';
import { useAuth } from '@/auth/AuthContext';
import { timeAgo } from '@/lib/format';
import { Badge, Button, Dialog, DialogFooter, Empty, PageSpinner, useToast } from '@/ui';
import { ConnectionDialog } from './ConnectionDialog';
import { PROVIDER_LABELS } from './format';
import { SetupNextStepBanner } from '@/onboarding';
import { usePlan } from '@/plan/usePlan';
import { OwnKeyPanel } from '@/plan/OwnKeyPanel';
import type { ConnectionFormValues } from './connection-form';

/**
 * Provider connections (BYOK): the encrypted credentials the gateway uses to
 * reach each upstream provider. Reads are open to any role; mutations are
 * owner/admin. Every "Unlock with your own key" button leads here, so the free plan's
 * how-to and the "move my assistants" step sit above the list (see {@link OwnKeyPanel}).
 */
export function ConnectionsPage() {
  const { canManageTeam } = useAuth();
  const toast = useToast();
  const { data: connections, isLoading, isError } = useConnections();
  const del = useDeleteConnection();
  const verify = useVerifyConnection();
  const [testingId, setTestingId] = useState<string | null>(null);
  // A key test only matters to the free plan's limits, so a server without free models (plan
  // `none`) shows neither the badge nor the button. Null while loading: no flag on a guess.
  const { plan } = usePlan();
  const flagUntested = plan !== null && plan.plan !== 'none';

  const [dialogOpen, setDialogOpen] = useState(false);
  const [editing, setEditing] = useState<ProviderConnection | null>(null);
  const [preset, setPreset] = useState<Partial<ConnectionFormValues> | undefined>(undefined);
  const [deleteId, setDeleteId] = useState<string | null>(null);

  function openCreate(withPreset?: Partial<ConnectionFormValues>) {
    setEditing(null);
    setPreset(withPreset);
    setDialogOpen(true);
  }

  function openEdit(c: ProviderConnection) {
    setEditing(c);
    setDialogOpen(true);
  }

  async function handleDelete() {
    if (!deleteId) return;
    try {
      await del.mutateAsync(deleteId);
      toast.success('Credential deleted');
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : 'Could not delete credential');
    } finally {
      setDeleteId(null);
    }
  }

  async function handleVerify(id: string) {
    setTestingId(id);
    try {
      const r = await verify.mutateAsync(id);
      if (r.verified) toast.success('The key works');
      else if (r.note) toast.toast(`Not tested yet. ${r.note}`, 'info');
      else toast.error(`The key test failed: ${r.error ?? 'no reason given'}`);
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : 'Could not test the key');
    } finally {
      setTestingId(null);
    }
  }

  return (
    <div className="flex flex-col gap-5">
      <SetupNextStepBanner step="credential" />
      <header className="flex items-center gap-4">
        <div>
          <h1 className="text-[22px] font-semibold tracking-tight">Credentials</h1>
          <p className="mt-1 text-[13px] text-muted">
            Your provider keys, encrypted at rest. Register a Model to point a callable name at a
            credential.
          </p>
        </div>
        {canManageTeam && (
          <Button variant="primary" className="ml-auto" onClick={() => openCreate()}>
            New credential
          </Button>
        )}
      </header>

      <OwnKeyPanel connections={connections} onAddKey={openCreate} />

      {isLoading ? (
        <PageSpinner />
      ) : isError ? (
        <Empty title="Couldn't load connections" description="Please try again." />
      ) : !connections || connections.length === 0 ? (
        <Empty
          title="No credentials yet"
          description="Add a provider key so the gateway can make model calls on your behalf."
          action={
            canManageTeam ? (
              <Button variant="primary" onClick={() => openCreate()}>
                New credential
              </Button>
            ) : undefined
          }
        />
      ) : (
        <ul className="overflow-hidden rounded-xl border border-line">
          {connections.map((c) => (
            <li
              key={c.id}
              className="flex items-center gap-4 border-b border-line-soft bg-surface px-4 py-3.5 last:border-b-0"
            >
              {c.managed ? <Badge tone="prod">Free</Badge> : <Badge tone="default">{PROVIDER_LABELS[c.provider]}</Badge>}
              <div className="min-w-0">
                <p className="flex items-center gap-2 truncate text-[14px] font-medium text-ink">
                  {c.label}
                  {flagUntested && !c.managed && c.verifiedAt === null && (
                    <Badge tone="warn" className="py-0.5 text-[11px]">Not verified</Badge>
                  )}
                </p>
                {c.managed ? (
                  <p className="mt-0.5 truncate text-[12px] text-faint">The free plan&apos;s models, on our key. You cannot edit or delete them.</p>
                ) : (
                  <p className="mt-0.5 truncate font-mono text-[12px] text-faint">
                    ••••{c.keyLastFour} · added {timeAgo(c.createdAt)}
                    {c.config.base_url ? ` · ${c.config.base_url}` : ''}
                  </p>
                )}
              </div>
              {canManageTeam && !c.managed && (
                <div className="ml-auto flex flex-none gap-2">
                  {flagUntested && c.verifiedAt === null && (
                    <Button size="sm" disabled={testingId === c.id} onClick={() => handleVerify(c.id)}>
                      {testingId === c.id ? 'Testing…' : 'Test key'}
                    </Button>
                  )}
                  <Button size="sm" onClick={() => openEdit(c)}>
                    Edit
                  </Button>
                  <Button size="sm" variant="danger" onClick={() => setDeleteId(c.id)}>
                    Delete
                  </Button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}

      <ConnectionDialog open={dialogOpen} onOpenChange={setDialogOpen} connection={editing} preset={preset} />

      <Dialog
        open={!!deleteId}
        onOpenChange={(o) => !o && setDeleteId(null)}
        title="Delete this credential?"
        description="Blocked if any model still uses it. Delete or reassign those models first. This cannot be undone."
      >
        <DialogFooter>
          <Button variant="ghost" onClick={() => setDeleteId(null)}>
            Cancel
          </Button>
          <Button variant="danger" disabled={del.isPending} onClick={handleDelete}>
            {del.isPending ? 'Deleting…' : 'Delete credential'}
          </Button>
        </DialogFooter>
      </Dialog>
    </div>
  );
}
