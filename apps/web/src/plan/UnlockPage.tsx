import { useState } from 'react';
import { Link } from 'react-router-dom';
import { ApiError, useConnections, useCreateConnection, useUpdateConnection, useVerifyConnection } from '@/api';
import type { ProviderConnection } from '@/api';
import { useAuth } from '@/auth/AuthContext';
import { ConnectionFields } from '@/gateway/ConnectionFields';
import { canSaveConnection, connectionConfig, initialConnectionForm } from '@/gateway/connection-form';
import type { ConnectionFormValues } from '@/gateway/connection-form';
import { PROVIDER_LABELS } from '@/gateway/format';
import { Button, NumberedCard, PageSpinner } from '@/ui';
import { MoveAssistants } from './MoveAssistants';
import { usePlan } from './usePlan';

/** OpenRouter's OpenAI-compatible API, which the key form starts on. */
export const OPENROUTER_BASE_URL = 'https://openrouter.ai/api/v1';

/** The key form's starting values: an OpenRouter key, so a newcomer only pastes the key. */
const OPENROUTER_PRESET: Partial<ConnectionFormValues> = {
  provider: 'openai_compatible',
  label: 'OpenRouter',
  baseUrl: OPENROUTER_BASE_URL,
};

/** The result of the last save or test on this screen. */
interface KeyResult {
  connection: ProviderConnection;
  verified: boolean;
  error: string | null;
  /** Set when the key could not be tested yet (no model on it): not a failure. */
  note: string | null;
}

/**
 * The one screen every "Unlock with your own key" button opens. It says what unlocking gives
 * and costs, walks through getting an OpenRouter key, saves and tests the key, and then offers
 * to move the team's assistants off the free model.
 */
export function UnlockPage() {
  const { canManageTeam } = useAuth();
  const { plan } = usePlan();
  const connections = useConnections();
  const [result, setResult] = useState<KeyResult | null>(null);

  if (!plan) return <PageSpinner />;

  // The key that counts: the one just saved and passed, or the team's own key from before.
  const ownId = result?.verified ? result.connection.id : plan.ownConnection?.id;
  const own = ownId ? (result?.connection.id === ownId ? result.connection : connections.data?.find((c) => c.id === ownId)) : undefined;
  // A key of the team's own that never passed its test: test it before asking for a new one.
  const untested = plan.plan === 'free' && !result ? connections.data?.find((c) => !c.managed && c.verifiedAt === null) : undefined;

  return (
    <div className="mx-auto flex w-full min-w-0 max-w-3xl flex-col gap-6" data-testid="unlock-page">
      <header>
        <h1 className="text-[22px] font-semibold tracking-tight">Unlock with your own key</h1>
        <p className="mt-1 text-[13px] text-muted">Connect your own provider key to remove the free plan&apos;s limits.</p>
      </header>

      {plan.plan === 'none' && (
        <p className="rounded-xl border border-line bg-surface px-4 py-3.5 text-[13px] text-ink">
          This server has no free models. Every model uses your own provider key, so there is nothing to unlock. Add your
          key under <Link to="/gateway/connections" className="text-accent hover:underline">Credentials</Link>.
        </p>
      )}

      {plan.plan === 'own_key' && plan.ownConnection && !result && (
        <p className="rounded-xl border border-accent/40 bg-accent/10 px-4 py-3.5 text-[13px] text-ink" data-testid="unlock-already">
          Unlocked with your own key: {plan.ownConnection.label} ({PROVIDER_LABELS[plan.ownConnection.provider] ?? plan.ownConnection.provider}).
        </p>
      )}

      {plan.plan !== 'none' && (
        <ol className="flex flex-col gap-3">
          <NumberedCard n={1} title="What unlocking gives you" testId="unlock-part-1">
            <p>Your own key removes the page, document and spreadsheet limits. It also turns on rerank, decision models and any model you choose.</p>
            <p>You pay your provider directly for what you use. We add nothing.</p>
          </NumberedCard>

          <NumberedCard n={2} title="Get a key from OpenRouter" testId="unlock-part-2">
            <p>We recommend OpenRouter. Any provider in the form below works too.</p>
            <ol className="flex list-decimal flex-col gap-1 pl-5" data-testid="unlock-steps">
              <li>
                Create an account at{' '}
                <a href="https://openrouter.ai" target="_blank" rel="noreferrer" className="text-accent hover:underline">openrouter.ai</a>.
              </li>
              <li>
                Create a key on OpenRouter&apos;s{' '}
                <a href="https://openrouter.ai/settings/keys" target="_blank" rel="noreferrer" className="text-accent hover:underline">Keys page</a>.
              </li>
              <li>Paste the key below and save it.</li>
            </ol>
            <p>
              OpenRouter works. Its free models allow about 50 requests a day until $10 of credit is bought, so a busy site
              needs a little credit.
            </p>
          </NumberedCard>

          <NumberedCard n={3} title="Paste your key" testId="unlock-part-3">
            {canManageTeam ? (
              <>
                {untested && <ExistingKeyCheck connection={untested} onVerified={setResult} />}
                <KeyForm result={result} onResult={setResult} />
              </>
            ) : (
              <p className="text-faint">Only a team owner or admin can add a key. Ask one of them.</p>
            )}
          </NumberedCard>

          {canManageTeam && own && (
            <NumberedCard n={4} title="Move my assistants to my own model" testId="unlock-part-4">
              <MoveAssistants connection={own} count={plan.agentsOnFreeModel} />
            </NumberedCard>
          )}
        </ol>
      )}

      {/* Free models can disappear while assistants still use them (the platform key was removed),
          so the move is offered whatever the plan is. */}
      {plan.plan === 'none' && plan.agentsOnFreeModel > 0 && canManageTeam && (
        <ol className="flex flex-col gap-3">
          <NumberedCard n={1} title="Move my assistants to my own model" testId="unlock-part-4">
            {own ? (
              <MoveAssistants connection={own} count={plan.agentsOnFreeModel} freeModelsGone />
            ) : (
              <p>
                Add your own key under <Link to="/gateway/connections" className="text-accent hover:underline">Credentials</Link>, then
                come back here to move the assistants that still use the free models.
              </p>
            )}
          </NumberedCard>
        </ol>
      )}
    </div>
  );
}

/**
 * Offers to test a key the team saved before, so a team whose key was never tested does not
 * paste a second one. A pass unlocks like a new key; a failure or "not tested yet" shows here
 * and leaves the new-key form as it is.
 */
function ExistingKeyCheck({ connection, onVerified }: { connection: ProviderConnection; onVerified: (r: KeyResult) => void }) {
  const verify = useVerifyConnection();
  const [outcome, setOutcome] = useState<string | null>(null);

  async function test() {
    setOutcome(null);
    try {
      const r = await verify.mutateAsync(connection.id);
      if (r.verified) onVerified({ connection, verified: true, error: null, note: null });
      else setOutcome(r.note ? `Not tested yet. ${r.note}` : `The test call failed: ${r.error ?? 'no reason given'}`);
    } catch (e) {
      setOutcome(e instanceof ApiError ? e.message : 'Could not test the key.');
    }
  }

  return (
    <div className="mb-4 flex flex-col gap-2 rounded-lg border border-line bg-surface px-3 py-2.5 text-ink" data-testid="unlock-existing-key">
      <p>
        You already saved a key: {connection.label} ({PROVIDER_LABELS[connection.provider] ?? connection.provider}). It has not
        passed a test yet. Test it before you add a new one.
      </p>
      {outcome && (
        <p role="status" className="text-muted">
          {outcome}
        </p>
      )}
      <div>
        <Button disabled={verify.isPending} onClick={test}>
          {verify.isPending ? 'Testing…' : 'Test your existing key'}
        </Button>
      </div>
    </div>
  );
}

/**
 * Saves the key and shows what the API's test call said. A key that fails stays saved, so the
 * next save updates it rather than adding a second credential.
 */
function KeyForm({ result, onResult }: { result: KeyResult | null; onResult: (r: KeyResult) => void }) {
  const create = useCreateConnection();
  const update = useUpdateConnection();
  const verify = useVerifyConnection();
  const [values, setValues] = useState<ConnectionFormValues>(() => initialConnectionForm(null, OPENROUTER_PRESET));
  const [error, setError] = useState<string | null>(null);
  const saved = result?.connection ?? null;
  const busy = create.isPending || update.isPending || verify.isPending;

  async function save() {
    setError(null);
    try {
      const connection = saved
        ? await update.mutateAsync({
            id: saved.id,
            body: { label: values.label.trim(), config: connectionConfig(values, false), ...(values.apiKey.trim() ? { apiKey: values.apiKey.trim() } : {}) },
          })
        : await create.mutateAsync({
            provider: values.provider,
            label: values.label.trim(),
            apiKey: values.apiKey.trim(),
            config: connectionConfig(values, false),
          });
      onResult({ connection, verified: connection.verifiedAt !== null, error: connection.verifyError ?? null, note: connection.verifyNote ?? null });
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not save the key.');
    }
  }

  async function testAgain() {
    if (!saved) return;
    setError(null);
    try {
      const r = await verify.mutateAsync(saved.id);
      onResult({ connection: saved, verified: r.verified, error: r.error, note: r.note });
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not test the key.');
    }
  }

  if (result?.verified) {
    return (
      <p className="rounded-lg border border-accent/40 bg-accent/10 px-3 py-2.5 text-ink" data-testid="unlock-verified">
        Your key works. The free plan&apos;s limits are off for this team.
      </p>
    );
  }

  return (
    <div className="flex w-full flex-col gap-3">
      <ConnectionFields value={values} onChange={setValues} editing={false} />
      {result && !result.verified && result.note && (
        <p className="rounded-lg border border-line bg-surface px-3 py-2.5 text-ink" data-testid="unlock-not-tested">
          The key is saved but not tested yet. {result.note}
        </p>
      )}
      {result && !result.verified && !result.note && (
        <div role="alert" className="rounded-lg border border-warn/50 bg-warn/10 px-3 py-2.5 text-ink" data-testid="unlock-verify-failed">
          <p>
            The key is saved, but the test call failed: <span className="font-mono text-[12.5px]">{result.error ?? 'no reason given'}</span>
          </p>
          <p className="mt-1 text-muted">Check the key, then save it again or test it again. Until it passes, the free plan&apos;s limits stay.</p>
        </div>
      )}
      {error && (
        <p role="alert" className="text-danger">
          {error}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="primary" disabled={busy || !canSaveConnection(values, saved !== null)} onClick={save}>
          {create.isPending || update.isPending ? 'Saving and testing…' : 'Save and test the key'}
        </Button>
        {saved && (
          <Button disabled={busy} onClick={testAgain}>
            {verify.isPending ? 'Testing…' : 'Test again'}
          </Button>
        )}
      </div>
    </div>
  );
}
