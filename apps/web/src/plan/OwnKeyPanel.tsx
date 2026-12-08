import { useEffect, useState } from 'react';
import type { ProviderConnection } from '@/api';
import { useAuth } from '@/auth/AuthContext';
import type { ConnectionFormValues } from '@/gateway/connection-form';
import { PROVIDER_LABELS } from '@/gateway/format';
import { Button } from '@/ui';
import { END_QUOTA_LABEL } from './EndQuotaButton';
import { MoveAssistants } from './MoveAssistants';
import { isOpenRouter } from './is-openrouter';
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
 * The free plan's part of the Credentials page, where every "End limited quota" button
 * leads. On the free plan it says what an own key gives and costs, how to get one from
 * OpenRouter (one click moves everything) and the manual route for another provider. Once the
 * team has a working key (or the free models are gone) and assistants or knowledge bases still
 * use the free models, it offers to move them to the team's key.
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
  // On a server whose free models are gone, bases cannot move as they are (FAQ Q27), so only assistants count.
  const baseCount = plan === null || plan.plan === 'none' ? 0 : plan.basesOnFreeModel;
  const wantsMove = plan !== null && plan.plan !== 'free' && (plan.agentsOnFreeModel > 0 || baseCount > 0) && canManageTeam;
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
        <h2 className="text-[14px] font-medium text-ink">{END_QUOTA_LABEL}</h2>
        <p>
          Assistants and knowledge bases on your own key have no limits. It also turns on rerank, decision models and any
          model you choose. You pay your provider directly for what you use. We add nothing.
        </p>
        <h3 className="text-[13px] font-medium text-ink">OpenRouter (recommended)</h3>
        <p>
          Once the key works, one click moves your assistants and knowledge bases to it. They keep the same models, so
          nothing is indexed again.
        </p>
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
          Only a key that passes its test counts.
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
        <h3 className="mt-2 text-[13px] font-medium text-ink">Another provider</h3>
        <p>
          Your knowledge bases are indexed again on an embedding model of your key, from the pages already stored. For a few
          minutes search finds nothing in them.
        </p>
        <ol className="flex list-decimal flex-col gap-1 pl-5" data-testid="other-provider-steps">
          <li>Add your key with New credential.</li>
          <li>Under Move to my own key, pick a chat model, type an embedding model on your key and click Test.</li>
          <li>Click Move everything to my key.</li>
        </ol>
      </section>
    );
  }

  if (!moveShown || !canManageTeam) return null;

  // A working OpenRouter key first: only it can take the knowledge bases, and the key that lifted
  // the plan may be an older one of another provider. Else the key that lifted the plan.
  const own =
    connections?.find((c) => !c.managed && c.verifiedAt !== null && isOpenRouter(c)) ??
    (plan.ownConnection ? connections?.find((c) => c.id === plan.ownConnection!.id) : undefined);
  const freeModelsGone = plan.plan === 'none';
  // An own-key team's key is still loading: show the card once it can do something.
  if (!own && !freeModelsGone) return null;
  return (
    <section className={CARD} data-testid="own-key-move">
      <h2 className="text-[14px] font-medium text-ink">Move to my own key</h2>
      {own ? (
        <MoveAssistants
          connection={own}
          count={plan.agentsOnFreeModel}
          baseCount={baseCount}
          freeModelsGone={freeModelsGone}
        />
      ) : (
        <p>Add your own key with New credential, then move the assistants that still use the free models here.</p>
      )}
    </section>
  );
}
