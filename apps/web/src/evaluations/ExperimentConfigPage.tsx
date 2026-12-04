import { useMemo, useState } from 'react';
import { useAuth } from '@/auth/AuthContext';
import { Link, useNavigate, useParams } from 'react-router-dom';
import {
  ApiError,
  filterPrompts,
  useAgents,
  useAliases,
  useAllPrompts,
  useCreateExperiment,
  useDataset,
  useModels,
  useStartRun,
  useVersions,
} from '@/api';
import type { Experiment } from '@/api';
import { LOCAL_EXPERIMENT_GUIDE_URL, StoredKeyRequired } from '@/gateway/StoredKeyRequired';
import { Button, Empty, Field, Input, PageSpinner, Select } from '@/ui';
import { JudgeModelField } from './JudgeModelField';
import { JudgePromptField, useJudgePromptHasNoVersion } from './JudgePromptField';
import { ModelCheckboxList } from './ModelCheckboxList';

/** Toggles membership of `id` in a `Set`, returning a new set (never mutates in place). */
function toggled(set: Set<string>, id: string, checked: boolean): Set<string> {
  const next = new Set(set);
  if (checked) next.add(id);
  else next.delete(id);
  return next;
}

/**
 * The `/evaluations/datasets/:id/run` screen: configure and start an
 * experiment against this dataset — pick the prompt under test, the specific
 * versions to sweep, and the models to run each version against. There is no
 * multi-select primitive in the `ui/` kit, so versions and models are plain
 * checkbox lists (the same pattern the feedback list page uses for row
 * selection).
 */
export function ExperimentConfigPage() {
  const { id: datasetId } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const dataset = useDataset(datasetId ?? null);
  const { canWrite } = useAuth();

  const [target, setTarget] = useState<'prompt' | 'agent'>('prompt');
  const [agentId, setAgentId] = useState('');
  const agents = useAgents();
  const [promptSearch, setPromptSearch] = useState('');
  const [promptId, setPromptId] = useState('');
  const [versionIds, setVersionIds] = useState<Set<string>>(new Set());
  const [models, setModels] = useState<Set<string>>(new Set());
  const [name, setName] = useState('');
  const [alias, setAlias] = useState('');
  const [judgeModel, setJudgeModel] = useState('');
  const [judgePrompt, setJudgePrompt] = useState<{ id: string; name: string } | null>(null);
  const judgeHasNoVersion = useJudgePromptHasNoVersion(judgePrompt);
  const [error, setError] = useState<string | null>(null);
  const [mismatchWarning, setMismatchWarning] = useState<{
    runId: string;
    warning: NonNullable<Experiment['promptMismatchWarning']>;
  } | null>(null);

  const allPrompts = useAllPrompts();
  const prompts = useMemo(
    () => filterPrompts(allPrompts.data ?? [], promptSearch),
    [allPrompts.data, promptSearch],
  );
  const versions = useVersions(promptId);
  const aliases = useAliases(promptId);
  const gatewayModels = useModels('chat', { hideFree: true });

  const createExperiment = useCreateExperiment();
  const startRun = useStartRun();
  const submitting = createExperiment.isPending || startRun.isPending;

  function selectPrompt(next: string) {
    setPromptId(next);
    setVersionIds(new Set());
    setAlias('');
    setMismatchWarning(null);
  }

  async function handleSubmit() {
    if (!datasetId) return;
    if (target === 'agent') {
      await submitAgent(datasetId);
      return;
    }
    if (!promptId) {
      setError('Pick a prompt.');
      return;
    }
    if (versionIds.size === 0) {
      setError('Pick at least one prompt version.');
      return;
    }
    if (models.size === 0) {
      setError('Pick at least one model.');
      return;
    }
    if (!judgeModel) {
      setError('Pick a judge model.');
      return;
    }
    setError(null);
    try {
      const experiment = await createExperiment.mutateAsync({
        dataset_id: datasetId,
        prompt_id: promptId,
        name: name.trim() || undefined,
        version_ids: [...versionIds],
        models: [...models],
        judge_model: judgeModel,
        ...(judgePrompt ? { judge_prompt_id: judgePrompt.id } : {}),
        ...(alias ? { alias } : {}),
      });
      const { run_id } = await startRun.mutateAsync(experiment.id);
      if (experiment.promptMismatchWarning) {
        // Informational only (design "Prompt-mismatch warning") — the run
        // has already started; show the warning (with a link to the run
        // that's already in flight) instead of navigating away or letting
        // the button re-arm into a duplicate paid run.
        setMismatchWarning({ runId: run_id, warning: experiment.promptMismatchWarning });
        return;
      }
      navigate(`/evaluations/runs/${run_id}`);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not start the run.');
    }
  }

  /** An agent experiment: the agent brings its own prompt, model and tools. */
  async function submitAgent(dsId: string) {
    if (!agentId) {
      setError('Pick an agent.');
      return;
    }
    if (!judgeModel) {
      setError('Pick a judge model.');
      return;
    }
    setError(null);
    try {
      const experiment = await createExperiment.mutateAsync({
        dataset_id: dsId,
        agent_id: agentId,
        name: name.trim() || undefined,
        judge_model: judgeModel,
        ...(judgePrompt ? { judge_prompt_id: judgePrompt.id } : {}),
      });
      const { run_id } = await startRun.mutateAsync(experiment.id);
      navigate(`/evaluations/runs/${run_id}`);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not start the run.');
    }
  }

  if (dataset.isLoading) return <PageSpinner />;
  if (dataset.isError || !dataset.data) {
    return <Empty title="Dataset not found" description="This dataset does not exist or is not in your team." />;
  }

  return (
    <div className="flex flex-col gap-5">
      <Link to={`/evaluations/datasets/${dataset.data.id}`} className="text-[12px] text-muted hover:text-ink">
        ← {dataset.data.name}
      </Link>

      <header>
        <h1 className="text-[20px] font-semibold tracking-tight">Run experiment</h1>
        <p className="mt-1 text-[13px] text-muted">
          {target === 'agent' ? 'Run an agent on' : 'Sweep prompt versions and models against'} "{dataset.data.name}" ({dataset.data.exampleCount} example
          {dataset.data.exampleCount === 1 ? '' : 's'}).
        </p>
      </header>

      <div className="flex max-w-2xl flex-col gap-5">
        <Field label="Experiment name" htmlFor="experiment-name" hint="Optional.">
          <Input
            id="experiment-name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="e.g. greeting sweep"
          />
        </Field>

        <Field label="What to test" htmlFor="experiment-target">
          <Select
            id="experiment-target"
            value={target}
            onChange={(e) => {
              setTarget(e.target.value as 'prompt' | 'agent');
              setError(null);
            }}
          >
            <option value="prompt">Prompt versions</option>
            <option value="agent">Agent</option>
          </Select>
        </Field>

        {target === 'agent' && (
          <Field
            label="Agent"
            htmlFor="experiment-agent"
            hint={
              <>
                Each example's input needs a <span className="font-mono">message</span>; other keys fill the prompt's
                variables, e.g. <span className="font-mono">{'{"message": "Refunds?", "tone": "friendly"}'}</span>.
              </>
            }
          >
            <Select id="experiment-agent" value={agentId} onChange={(e) => setAgentId(e.target.value)} disabled={agents.isLoading}>
              <option value="">{agents.isLoading ? 'Loading…' : 'Select an agent'}</option>
              {(agents.data ?? []).map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </Select>
          </Field>
        )}

        {target === 'prompt' && (
          <Field label="Prompt" htmlFor="experiment-prompt-search" hint="The prompt whose versions you want to compare.">
            <div className="flex flex-col gap-2">
              <Input
                id="experiment-prompt-search"
                value={promptSearch}
                onChange={(e) => setPromptSearch(e.target.value)}
                placeholder="Search prompts…"
              />
              <Select
                aria-label="Prompt"
                value={promptId}
                onChange={(e) => selectPrompt(e.target.value)}
                disabled={allPrompts.isLoading}
              >
                <option value="">{allPrompts.isLoading ? 'Loading…' : 'Select a prompt'}</option>
                {prompts.map((p) => (
                  <option key={p.id} value={p.id}>{p.name}</option>
                ))}
              </Select>
            </div>
          </Field>
        )}

        {target === 'prompt' && promptId && (
          <Field label="Versions" hint="At least one. The run adds an automatic baseline for comparison (see Baseline alias below).">
            {versions.isLoading ? (
              <PageSpinner />
            ) : versions.isError ? (
              <Empty title="Couldn’t load versions" description="Something went wrong. Try again." />
            ) : (versions.data ?? []).length === 0 ? (
              <Empty title="No versions yet" description="This prompt has no committed versions." />
            ) : (
              <ul className="flex flex-col gap-1.5 rounded-md border border-line-soft bg-elevated p-2.5" data-testid="version-checkboxes">
                {(versions.data ?? []).map((v) => (
                  <li key={v.id} className="flex items-center gap-2 text-[13px]">
                    <input
                      type="checkbox"
                      id={`version-${v.id}`}
                      checked={versionIds.has(v.id)}
                      onChange={(e) => setVersionIds((cur) => toggled(cur, v.id, e.target.checked))}
                      className="h-4 w-4 accent-varhi"
                    />
                    <label htmlFor={`version-${v.id}`} className="flex-1 cursor-pointer">
                      <span className="font-mono">v{v.versionNumber}</span>
                      {v.variables.length > 0 && (
                        <span className="ml-2 text-[12px] text-faint">{v.variables.join(', ')}</span>
                      )}
                    </label>
                  </li>
                ))}
              </ul>
            )}
          </Field>
        )}

        {target === 'prompt' && promptId && (
          <Field label="Baseline alias" htmlFor="experiment-alias" hint="Which version the automatic baseline cell compares against. Leave unset to use production, falling back to the latest committed version if there's no production alias yet.">
            <Select
              aria-label="Baseline alias"
              id="experiment-alias"
              value={alias}
              onChange={(e) => setAlias(e.target.value)}
              disabled={aliases.isLoading}
            >
              <option value="">Use production (or latest)</option>
              {(aliases.data ?? []).map((a) => (
                <option key={a.id} value={a.alias}>{a.alias} (v{a.versionNumber})</option>
              ))}
            </Select>
          </Field>
        )}

        {target === 'prompt' && (
          <Field label="Models" hint="At least one — every selected version is run against every selected model.">
            {gatewayModels.isLoading ? (
              <PageSpinner />
            ) : gatewayModels.isError ? (
              <Empty title="Couldn’t load models" description="Something went wrong. Try again." />
            ) : (gatewayModels.data ?? []).length === 0 ? (
              <StoredKeyRequired compact feature="An evaluation run" alternative={<>To evaluate a dataset with your own key instead, run a{' '}<a href={LOCAL_EXPERIMENT_GUIDE_URL} target="_blank" rel="noreferrer" className="text-accent hover:underline">local experiment</a>: the SDK runs your app and scorers on your machine and uploads the results as a normal run.</>} />
            ) : (
              <ModelCheckboxList
                models={gatewayModels.data ?? []}
                selected={models}
                onToggle={(publicName, checked) => setModels((cur) => toggled(cur, publicName, checked))}
                idPrefix="model"
                data-testid="model-checkboxes"
              />
            )}
          </Field>
        )}

        <JudgeModelField id="experiment-judge-model" value={judgeModel} onChange={setJudgeModel} grades="every result" />

        <JudgePromptField
          id="experiment-judge-prompt"
          value={judgePrompt}
          onChange={setJudgePrompt}
          newPromptName={`${dataset.data.name} judge`}
          grades="every result"
          dataset={{ examples: dataset.data.examples, overallFeedback: dataset.data.overallFeedback }}
        />

        {mismatchWarning && (
          <p className="text-[13px] text-warn">
            Heads up: this dataset's examples came from{' '}
            {mismatchWarning.warning.mismatchedPrompts.map((p) => `"${p.name}" (${p.exampleCount})`).join(', ')}, not
            the prompt you picked. The run has started anyway —{' '}
            <Link to={`/evaluations/runs/${mismatchWarning.runId}`} className="underline">
              open it
            </Link>
            .
          </p>
        )}

        {error && <p className="text-[13px] text-danger">{error}</p>}

        <div>
          {/* Starting a run bills one provider call per cell and the API gates it at
              owner/admin/editor. A viewer who arrived here by URL is told why rather
              than handed a button that 403s. */}
          {canWrite ? (
            <Button
              variant="primary"
              disabled={submitting || (judgeHasNoVersion && !mismatchWarning)}
              onClick={mismatchWarning ? () => navigate(`/evaluations/runs/${mismatchWarning.runId}`) : handleSubmit}
            >
              {submitting ? 'Starting…' : mismatchWarning ? 'Open run' : 'Start run'}
            </Button>
          ) : (
            <p className="text-[13px] text-muted" data-testid="run-not-permitted">
              Starting a run needs an editor role or higher. Ask an admin on your team.
            </p>
          )}
        </div>
      </div>
    </div>
  );
}
