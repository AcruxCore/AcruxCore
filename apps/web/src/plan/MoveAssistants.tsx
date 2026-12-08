import { useState } from 'react';
import { Link } from 'react-router-dom';
import { ApiError, useConnectionModels, useModels, useMoveAssistants, useTestChatModel, useTestEmbeddingModel } from '@/api';
import type { MoveAssistantsResult, ProviderConnection, TestChatModelResult, TestEmbeddingModelResult } from '@/api';
import { PROVIDER_LABELS } from '@/gateway/format';
import { Button, Combobox, Field, Input } from '@/ui';
import { isOpenRouter } from './is-openrouter';
import { formatCount } from './plan-format';
import { usePlan } from './usePlan';

export interface MoveAssistantsProps {
  /** The team's own, verified key. */
  connection: ProviderConnection;
  /** Agents on the free chat model, from `GET /plan`. */
  count: number;
  /** Knowledge bases on the free embedding model, from `GET /plan`; 0 on a server whose free models are gone. */
  baseCount?: number;
  /** True on plan `none`: the free models are gone, so no limit applies and the assistants cannot answer. */
  freeModelsGone?: boolean;
}

/**
 * The move to the team's own key: creates a chat model on it and moves every agent on the free
 * chat model to it. On an OpenRouter key the free plan's own model is filled in, so answers stay
 * the same, and knowledge bases on the free embedding model move too, to the same model on the
 * key, so nothing is indexed again. Any other key picks a chat model from the provider's list,
 * with nothing chosen for the user, and has a field for an embedding model id: typed, not picked,
 * because some providers list no embedding models. Once its Test passes, the move re-indexes the
 * knowledge bases on it. Left empty, only the assistants move.
 */
export function MoveAssistants({ connection, count, baseCount = 0, freeModelsGone = false }: MoveAssistantsProps) {
  const move = useMoveAssistants();
  const freeChat = useModels('chat').data?.find((m) => m.managed);
  const freeEmbedding = useModels('embedding').data?.find((m) => m.managed);
  const { refresh: refreshPlan } = usePlan();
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
  // A key that is not OpenRouter takes the bases on a typed embedding model, once it passed its test.
  const asksEmbedding = !openRouter && baseCount > 0;
  const [embeddingTyped, setEmbeddingTyped] = useState('');
  const embeddingId = embeddingTyped.trim();
  const tester = useTestEmbeddingModel();
  const [embeddingTest, setEmbeddingTest] = useState<{ model: string; result: TestEmbeddingModelResult } | null>(null);
  const embeddingPassed = asksEmbedding && embeddingId !== '' && embeddingTest?.model === embeddingId && embeddingTest.result.ok;
  const movesBases = (openRouter && baseCount > 0) || embeddingPassed;
  const wantsBases = (openRouter && baseCount > 0) || (asksEmbedding && embeddingId !== '');
  // With no assistant to move the API never reads the chat model, but the body still names one.
  const upstreamModel = count === 0 ? (freeChat?.upstreamModel ?? '') : picking ? picked.trim() : (sameModel ?? '');
  const bases = baseCount === 1 ? '1 knowledge base' : `${formatCount(baseCount)} knowledge bases`;
  const basesLine =
    baseCount === 0 ? null : openRouter ? (
      <p>
        {bases} {baseCount === 1 ? 'embeds' : 'embed'} on our free model. {baseCount === 1 ? 'It moves' : 'They move'} to the same
        model on your key, so nothing is indexed again and {baseCount === 1 ? 'its' : 'their'} page limit ends.
      </p>
    ) : (
      <p>
        {bases} {baseCount === 1 ? 'embeds' : 'embed'} on our free model, so {baseCount === 1 ? 'its' : 'their'} pages still count
        toward the free limit. Type an embedding model on your key and click Test. Moving indexes{' '}
        {baseCount === 1 ? 'it' : 'them'} again on that model from the pages already stored, so for a few minutes search finds
        nothing in {baseCount === 1 ? 'it' : 'them'} and your assistants answer without {baseCount === 1 ? 'it' : 'them'}. Leave
        the field empty to keep {baseCount === 1 ? 'it' : 'them'} on the free model.
      </p>
    );

  if (done) {
    const n = done.movedAgentIds.length;
    const k = done.movedKnowledgeBaseIds.length;
    return (
      <p className="rounded-lg border border-accent/40 bg-accent/10 px-3 py-2.5 text-ink" data-testid="move-done">
        Done.{' '}
        {done.model && n > 0 && (
          <>
            {n === 1 ? '1 assistant now answers' : `${formatCount(n)} assistants now answer`} on{' '}
            <code className="font-mono text-[12.5px]">{done.model.publicName}</code> with your own key.{' '}
          </>
        )}
        {done.embeddingModel && k > 0 && !done.reindexing && (
          <>
            {k === 1 ? '1 knowledge base now embeds' : `${formatCount(k)} knowledge bases now embed`} on{' '}
            <code className="font-mono text-[12.5px]">{done.embeddingModel.publicName}</code> with your own key.{' '}
          </>
        )}
        {done.embeddingModel && k > 0 && done.reindexing && (
          <>
            {k === 1 ? '1 knowledge base is' : `${formatCount(k)} knowledge bases are`} re-indexing on{' '}
            <code className="font-mono text-[12.5px]">{done.embeddingModel.publicName}</code> with your own key.{' '}
            {k === 1 ? 'Its' : 'Their'} pages are searchable again in a few minutes.{' '}
          </>
        )}
        <Link to={n > 0 ? '/agents' : '/knowledge'} className="text-accent hover:underline">
          {n > 0 ? 'Open your agents' : 'Open your knowledge bases'}
        </Link>
      </p>
    );
  }

  if (count === 0 && baseCount === 0) {
    return <p data-testid="move-nothing">Nothing uses the free models, so there is nothing to move.</p>;
  }

  async function submit() {
    setError(null);
    try {
      setDone(await move.mutateAsync({ connectionId: connection.id, upstreamModel, ...(embeddingPassed ? { embeddingModel: embeddingId } : {}) }));
    } catch (e) {
      // Everything was moved already (in another tab, say): read the plan again so the card
      // says there is nothing left, instead of showing an error for a stale screen.
      if (e instanceof ApiError && e.code === 'NOTHING_TO_MOVE') refreshPlan();
      else setError(e instanceof ApiError ? e.message : 'Could not move to your key.');
    }
  }

  async function testEmbedding() {
    const model = embeddingId;
    try {
      setEmbeddingTest({ model, result: await tester.mutateAsync({ connectionId: connection.id, upstreamModel: model }) });
    } catch (e) {
      setEmbeddingTest({ model, result: { ok: false, error: e instanceof ApiError ? e.message : 'The test could not run.' } });
    }
  }

  const assistants = count === 1 ? '1 assistant' : `${formatCount(count)} assistants`;
  // A typed embedding model must pass its test; with nothing to move but bases, it must be typed.
  const blocked = (count > 0 && upstreamModel === '') || (wantsBases && !movesBases) || (count === 0 && !movesBases);
  const shownTest = embeddingTest !== null && embeddingTest.model === embeddingId ? embeddingTest.result : null;

  return (
    <div className="flex w-full flex-col gap-3" data-testid="move-assistants">
      {count > 0 &&
        (freeModelsGone ? (
          <p>
            {assistants} {count === 1 ? 'uses' : 'use'} our free model, which is not available now. {count === 1 ? 'It stops' : 'They stop'} working
            until {count === 1 ? 'it is' : 'they are'} moved to a model on your own key. Their prompts stay as they are.
          </p>
        ) : (
          <p>
            {assistants} still {count === 1 ? 'answers' : 'answer'} on our free model, and {count === 1 ? 'its' : 'their'} answers
            count toward the monthly limit. Moving {count === 1 ? 'it' : 'them'} to a model on your key ends that limit for{' '}
            {count === 1 ? 'it' : 'them'}. {count === 1 ? 'Its prompt stays as it is.' : 'Their prompts stay as they are.'}
          </p>
        ))}
      {basesLine}

      {count === 0 ? null : picking ? (
        <ModelPicker connection={connection} value={picked} onChange={setPicked} openRouter={openRouter} />
      ) : (
        <div className="flex flex-col gap-1">
          <p className="text-ink">
            Chat model: <code className="font-mono text-[12.5px]" data-testid="move-model">{sameModel}</code>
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

      {asksEmbedding && (
        <div className="flex w-full flex-col gap-1">
          <Field label="Embedding model" htmlFor="move-embedding-model">
            <div className="flex w-full gap-2">
              <Input
                id="move-embedding-model"
                className="font-mono"
                value={embeddingTyped}
                onChange={(e) => setEmbeddingTyped(e.target.value)}
                placeholder="e.g. text-embedding-3-small"
              />
              <Button variant="default" aria-label="Test embedding model" disabled={embeddingId === '' || tester.isPending} onClick={testEmbedding}>
                {tester.isPending ? 'Testing…' : 'Test'}
              </Button>
            </div>
          </Field>
          {shownTest?.ok === true && <p className="text-ink">It works. Its vectors have {formatCount(shownTest.dimensions)} numbers.</p>}
          {shownTest?.ok === false && (
            <p role="alert" className="text-danger">
              It did not work: {shownTest.error}
            </p>
          )}
        </div>
      )}
      {openRouter && baseCount > 0 && freeEmbedding && (
        <p className="text-ink">
          Embedding model:{' '}
          <code className="font-mono text-[12.5px]" data-testid="move-embedding-model">
            {freeEmbedding.upstreamModel}
          </code>
        </p>
      )}
      {error && (
        <p role="alert" className="text-danger">
          {error}
        </p>
      )}
      <Button variant="primary" disabled={move.isPending || blocked} onClick={submit}>
        {move.isPending ? 'Moving…' : wantsBases ? 'Move everything to my key' : 'Move my assistants to my own model'}
      </Button>
    </div>
  );
}

/**
 * The provider's own model list, searchable. Free text stays possible because the list can fail
 * to load; the API refuses an id the list lacks, and tests an id it cannot check against a list.
 * Its Test button sends one message through the key with the chosen id; the result is shown only
 * while the field still holds the id that was tested. Moving does not wait for it.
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
  const tester = useTestChatModel();
  const [test, setTest] = useState<{ model: string; result: TestChatModelResult } | null>(null);
  const modelId = value.trim();
  const shownTest = test !== null && test.model === modelId ? test.result : null;

  async function testChat() {
    const model = modelId;
    try {
      setTest({ model, result: await tester.mutateAsync({ connectionId: connection.id, upstreamModel: model }) });
    } catch (e) {
      setTest({ model, result: { ok: false, error: e instanceof ApiError ? e.message : 'The test could not run.' } });
    }
  }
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
        <div className="flex w-full gap-2">
          <div className="min-w-0 flex-1">
            <Combobox id="move-model" options={models.map((m) => ({ value: m.id }))} value={value} onChange={onChange} placeholder="Search models" />
          </div>
          <Button variant="default" aria-label="Test chat model" disabled={modelId === '' || tester.isPending} onClick={testChat}>
            {tester.isPending ? 'Testing…' : 'Test'}
          </Button>
        </div>
      </Field>
      {shownTest?.ok === true && <p className="text-ink">It works. It answered in {(shownTest.latencyMs / 1000).toFixed(1)} seconds.</p>}
      {shownTest?.ok === false && (
        <p role="alert" className="text-danger">
          It did not work: {shownTest.error}
        </p>
      )}
      {openRouter && (
        <p>
          Models whose id ends in <code className="font-mono text-[12.5px]">:free</code> cost nothing, but they allow about 50
          requests a day until $10 of credit is bought.
        </p>
      )}
    </div>
  );
}
