import { useEffect, useState } from 'react';
import type { ProviderConnection } from '@/api';
import { useCreateConnection, useUpdateConnection, ApiError } from '@/api';
import { Button, Dialog, DialogFooter, useToast } from '@/ui';
import { ConnectionFields } from './ConnectionFields';
import { canSaveConnection, connectionConfig, initialConnectionForm } from './connection-form';
import type { ConnectionFormValues } from './connection-form';
import { formatHeaderLines } from './connection-headers';
import { usePlan } from '@/plan/usePlan';

export interface ConnectionDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** When set, the dialog edits this credential instead of creating a new one. */
  connection?: ProviderConnection | null;
  /** Starting values for a new credential, such as an OpenRouter key's base URL. Ignored on edit. */
  preset?: Partial<ConnectionFormValues>;
}

/**
 * Create or edit a BYOK credential (provider + key + optional base URL). Provider
 * is immutable once created; on edit the API key field rotates the stored secret
 * only if filled. Routing/pricing now live on Models, not on the credential.
 *
 * The API tests a new key on save. The save stands either way, and the toast says whether
 * the key worked, with the provider's reason when it did not. A key that could not be tested
 * yet (no model on it) gets a neutral note, not a failure. On a server without free models
 * (plan `none`, once loaded) the neutral note is left out, but a key the provider refused is always reported.
 * On the free plan, a key that passes says the plan's limits are now off.
 */
export function ConnectionDialog({ open, onOpenChange, connection, preset }: ConnectionDialogProps) {
  const editing = !!connection;
  const toast = useToast();
  const create = useCreateConnection();
  const update = useUpdateConnection();
  const [values, setValues] = useState<ConnectionFormValues>(() => initialConnectionForm(connection ?? null, preset));
  // Only a loaded plan `none` hides the neutral note. A refused key is reported on every plan,
  // and while the plan loads (null) the note shows as for a free or own-key team.
  const { plan } = usePlan();
  const reportNote = plan === null || plan.plan !== 'none';

  // Reset the form whenever the dialog opens (fresh create, or hydrate for edit).
  useEffect(() => {
    if (open) setValues(initialConnectionForm(connection ?? null, preset));
  }, [open, connection, preset]);

  const busy = create.isPending || update.isPending;
  const hadHeaders = !!connection && formatHeaderLines(connection.config.headers) !== '';

  async function handleSubmit() {
    try {
      let saved: ProviderConnection;
      if (editing && connection) {
        const body: { label?: string; apiKey?: string; config?: Record<string, unknown> } = {
          label: values.label.trim(),
          config: connectionConfig(values, hadHeaders),
        };
        if (values.apiKey.trim()) body.apiKey = values.apiKey.trim();
        saved = await update.mutateAsync({ id: connection.id, body });
      } else {
        saved = await create.mutateAsync({
          provider: values.provider,
          label: values.label.trim(),
          apiKey: values.apiKey.trim(),
          config: connectionConfig(values, false),
        });
      }
      // A label-only edit does not test the key again, so there is no new result to report.
      const done = editing ? 'Credential updated' : 'Credential created';
      if (saved.verifyError) toast.error(`Credential saved, but the key test failed: ${saved.verifyError}`);
      else if (reportNote && saved.verifyNote) toast.toast(`${done}. ${saved.verifyNote}`, 'info');
      // The first working key on the free plan lifts the limits only for what runs on it (FAQ Q27), so say so.
      else if (plan?.plan === 'free' && saved.verifiedAt) {
        toast.success(`${done}. Your key works. Assistants and knowledge bases on it have no limits. Move the ones on the free models from Credentials.`);
      }
      else toast.success(done);
      onOpenChange(false);
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : 'Could not save credential');
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={editing ? 'Edit credential' : 'New credential'}
      description={
        editing
          ? 'Update the label, base URL, or rotate the stored key.'
          : 'Add a provider credential. The key is encrypted at rest and never shown again. Register a Model to use it.'
      }
    >
      <ConnectionFields value={values} onChange={setValues} editing={editing} />

      <DialogFooter>
        <Button variant="ghost" onClick={() => onOpenChange(false)}>
          Cancel
        </Button>
        <Button variant="primary" disabled={busy || !canSaveConnection(values, editing)} onClick={handleSubmit}>
          {busy ? 'Saving…' : editing ? 'Save changes' : 'Create credential'}
        </Button>
      </DialogFooter>
    </Dialog>
  );
}
