import { useState } from 'react';
import { Link } from 'react-router-dom';
import { ApiError, useConnectionModels, useModels, useMoveAssistants } from '@/api';
import type { MoveAssistantsResult, ProviderConnection } from '@/api';
import { PROVIDER_LABELS } from '@/gateway/format';
import { Button, Combobox, Field } from '@/ui';
import { isOpenRouter } from './is-openrouter';
import { formatCount } from './plan-format';

export interface MoveAssistantsProps {
  /** The team's own, verified key. */
  connection: ProviderConnection;
  /** Agents on the free chat model, from `GET /plan`. */
  count: number;
  /** True on plan `none`: the free models are gone, so no limit applies and the assistants cannot answer. */
  freeModelsGone?: boolean;
}

/**
 * "Move my assistants to my own model": creates a chat model on the team's own key and moves
 * every agent on the free chat model to it. On an OpenRouter key the free plan's own model is
 * filled in, so answers stay the same; any other key picks from the provider's model list,
 * with nothing chosen for the user.
 */
export function MoveAssistants({ connection, count, freeModelsGone = false }: MoveAssistantsProps) {
  const move = useMoveAssistants();
  const freeChat = useModels('chat').data?.find((m) => m.managed);
  const openRouter = isOpenRouter(connection);
  // On OpenRouter the free plan's own model is the default; "Pick another model" opens the list.
  const sameModel = openRouter && freeChat ? freeChat.upstreamModel : null;
  // Null until the user clicks "Pick another model", so the default follows the models list
  // once it loads instead of freezing on the first render's empty list.
  const [pickChosen, setPicking] = useState<boolean | null>(null);
  const picking = pickChosen ?? sameModel === null;
  const [picked, setPicked] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<MoveAssistantsResult | null>(null);
  const upstreamModel = picking ? picked.trim() : (sameModel ?? '');

  if (done) {
    const n = done.movedAgentIds.length;
    return (
      <p className="rounded-lg border border-accent/40 bg-accent/10 px-3 py-2.5 text-ink" data-testid="move-done">
        Done. {n === 1 ? '1 assistant now answers' : `${formatCount(n)} assistants now answer`} on{' '}
        <code className="font-mono text-[12.5px]">{done.model.publicName}</code> with your own key.{' '}
        <Link to="/agents" className="text-accent hover:underline">Open your agents</Link>
      </p>
    );
  }

  if (count === 0) {
    return <p data-testid="move-nothing">No assistant uses the free model, so there is nothing to move.</p>;
  }

  async function submit() {
    setError(null);
    try {
      setDone(await move.mutateAsync({ connectionId: connection.id, upstreamModel }));
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not move your assistants.');
    }
  }

  const assistants = count === 1 ? '1 assistant' : `${formatCount(count)} assistants`;

  return (
    <div className="flex w-full flex-col gap-3" data-testid="move-assistants">
      {freeModelsGone ? (
        <p>
          {assistants} {count === 1 ? 'uses' : 'use'} our free model, which is not available now. {count === 1 ? 'It stops' : 'They stop'} working
          until {count === 1 ? 'it is' : 'they are'} moved to a model on your own key. Their prompts stay as they are.
        </p>
      ) : (
        <p>
          Your key works, so the content limits are off. {assistants} still {count === 1 ? 'answers' : 'answer'} on our free
          model, and those answers still count toward the monthly limit. Moving them to a model on your key ends that limit
          for them. Their prompts stay as they are.
        </p>
      )}

      {picking ? (
        <ModelPicker connection={connection} value={picked} onChange={setPicked} openRouter={openRouter} />
      ) : (
        <div className="flex flex-col gap-1">
          <p className="text-ink">
            Model: <code className="font-mono text-[12.5px]" data-testid="move-model">{sameModel}</code>
          </p>
          <p>
            This is the model the free plan uses, so answers stay the same. Your OpenRouter credit pays for each answer at
            that model&apos;s price.{' '}
            <button type="button" className="text-accent hover:underline" onClick={() => setPicking(true)}>
              Pick another model
            </button>
          </p>
        </div>
      )}

      {error && (
        <p role="alert" className="text-danger">
          {error}
        </p>
      )}
      <Button variant="primary" disabled={move.isPending || upstreamModel === ''} onClick={submit}>
        {move.isPending ? 'Moving…' : 'Move my assistants to my own model'}
      </Button>
    </div>
  );
}

/**
 * The provider's own model list, searchable. Free text stays possible because the list can fail
 * to load; the API refuses an id the list lacks, and tests an id it cannot check against a list.
 */
function ModelPicker({
  connection,
  value,
  onChange,
  openRouter,
}: {
  connection: ProviderConnection;
  value: string;
  onChange: (v: string) => void;
  openRouter: boolean;
}) {
  const listed = useConnectionModels(connection.id);
  const models = listed.data?.ok ? (listed.data.models ?? []) : [];
  const provider = PROVIDER_LABELS[connection.provider] ?? connection.provider;
  const hint = listed.isLoading
    ? `Loading the models this ${provider} key can call…`
    : listed.data?.ok
      ? `${formatCount(models.length)} models. Type to search, then pick one from the list.`
      : `Could not load the model list: ${listed.data?.error ?? (listed.error as Error | null)?.message ?? 'unknown error'}. Type the model id. It gets one test call before your assistants move.`;

  return (
    <div className="flex w-full flex-col gap-2">
      <Field label="Model" htmlFor="move-model" hint={hint}>
        <Combobox id="move-model" options={models.map((m) => ({ value: m.id }))} value={value} onChange={onChange} placeholder="Search models" />
      </Field>
      {openRouter && (
        <p>
          Models whose id ends in <code className="font-mono text-[12.5px]">:free</code> cost nothing, but they allow about 50
          requests a day until $10 of credit is bought.
        </p>
      )}
    </div>
  );
}
