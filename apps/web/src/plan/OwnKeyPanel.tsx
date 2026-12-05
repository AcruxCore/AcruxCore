import { useEffect, useState } from 'react';
import type { ProviderConnection } from '@/api';
import { useAuth } from '@/auth/AuthContext';
import type { ConnectionFormValues } from '@/gateway/connection-form';
import { PROVIDER_LABELS } from '@/gateway/format';
import { Button } from '@/ui';
import { MoveAssistants } from './MoveAssistants';
import { OPENROUTER_PRESET } from './openrouter-preset';
import { usePlan } from './usePlan';

export interface OwnKeyPanelProps {
  /** The team's credentials, as the Credentials page lists them; undefined while they load. */
  connections: ProviderConnection[] | undefined;
  /** Opens the new-credential dialog with these starting values. */
  onAddKey: (preset: Partial<ConnectionFormValues>) => void;
}

const CARD = 'flex min-w-0 flex-col items-start gap-2 rounded-xl border border-line bg-surface px-4 py-3.5 text-[13px] text-muted';
const LINK = 'text-accent hover:underline';

/**
 * The free plan's part of the Credentials page, where every "Unlock with your own key" button
 * leads. On the free plan it says what an own key gives and costs and how to get one from
 * OpenRouter. Once the team has a working key (or the free models are gone) and assistants
 * still answer on the free model, it offers to move them to a model on the team's key.
 *
 * The move card stays for the rest of the visit once shown, so its "Done" message is not
 * removed by the plan refresh that the move itself causes.
 *
 * @returns Nothing while the plan loads, on a team with nothing to unlock or move, and on a
 *   server without free models whose assistants are all on own models.
 */
export function OwnKeyPanel({ connections, onAddKey }: OwnKeyPanelProps) {
  const { canManageTeam } = useAuth();
  const { plan } = usePlan();
  const wantsMove = plan !== null && plan.plan !== 'free' && plan.agentsOnFreeModel > 0 && canManageTeam;
  const [moveShown, setMoveShown] = useState(false);
  useEffect(() => {
    if (wantsMove) setMoveShown(true);
  }, [wantsMove]);

  if (!plan) return null;

  if (plan.plan === 'free') {
    // A key of the team's own that never passed its test: test it before adding another one.
    const untested = connections?.find((c) => !c.managed && c.verifiedAt === null);
    return (
      <section className={CARD} data-testid="own-key-panel">
        <h2 className="text-[14px] font-medium text-ink">Unlock with your own key</h2>
        <p>
          Your own key removes the page, document and spreadsheet limits. It also turns on rerank, decision models and any
          model you choose. You pay your provider directly for what you use. We add nothing.
        </p>
        <p>We recommend OpenRouter. Any provider under New credential works too.</p>
        <ol className="flex list-decimal flex-col gap-1 pl-5" data-testid="own-key-steps">
          <li>
            Create an account at{' '}
            <a href="https://openrouter.ai" target="_blank" rel="noreferrer" className={LINK}>openrouter.ai</a>.
          </li>
          <li>
            Create a key on OpenRouter&apos;s{' '}
            <a href="https://openrouter.ai/settings/keys" target="_blank" rel="noreferrer" className={LINK}>Keys page</a>.
          </li>
          <li>Click Add an OpenRouter key and paste the key.</li>
        </ol>
        <p>
          Its free models allow about 50 requests a day until $10 of credit is bought, so a busy site needs a little credit.
          Only a key that passes its test removes the limits.
        </p>
        {untested && (
          <p className="text-ink" data-testid="own-key-untested">
            You already saved a key: {untested.label} ({PROVIDER_LABELS[untested.provider] ?? untested.provider}). It has not
            passed a test yet. Click Test key next to it before you add a new one.
          </p>
        )}
        {canManageTeam ? (
          <Button variant="primary" onClick={() => onAddKey(OPENROUTER_PRESET)}>
            Add an OpenRouter key
          </Button>
        ) : (
          <p className="text-faint">Only a team owner or admin can add a key. Ask one of them.</p>
        )}
      </section>
    );
  }

  if (!moveShown || !canManageTeam) return null;

  // The key that lifted the limits, or on a server without free models the team's own key.
  const own = plan.ownConnection ? connections?.find((c) => c.id === plan.ownConnection!.id) : undefined;
  const freeModelsGone = plan.plan === 'none';
  // An own-key team's key is still loading: show the card once it can do something.
  if (!own && !freeModelsGone) return null;
  return (
    <section className={CARD} data-testid="own-key-move">
      <h2 className="text-[14px] font-medium text-ink">Move my assistants to my own model</h2>
      {own ? (
        <MoveAssistants connection={own} count={plan.agentsOnFreeModel} freeModelsGone={freeModelsGone} />
      ) : (
        <p>Add your own key with New credential, then move the assistants that still use the free models here.</p>
      )}
    </section>
  );
}
