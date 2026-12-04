import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ApiError, filterPrompts, useAliases, useAllPrompts, useCreateDatasetFromFeedback, useModels, useOptimize } from '@/api';
import type { StartRunResponse } from '@/api';
import { StoredKeyRequired } from '@/gateway/StoredKeyRequired';
import { Button, Dialog, DialogFooter, Field, Input, Select, Textarea } from '@/ui';
import { DEFAULT_DRAFT_COUNT, DraftCountField } from './DraftCountField';
import { JudgeModelField } from './JudgeModelField';
import { JudgePromptField, useJudgePromptHasNoVersion } from './JudgePromptField';
import { datasetForAttempt, type AttemptDataset } from './improve-from-feedback';
import { ModelCheckboxList } from './ModelCheckboxList';

export interface ImproveFromFeedbackDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Ids of the feedback rows selected on the feedback list page. */
  feedbackIds: string[];
  /** Called once the optimize run has been kicked off — the caller uses this to clear its selection. */
  onStarted?: () => void;
}

/**
 * "Improve from feedback": builds a dataset from the selected feedback rows
 * (same `POST /datasets/from-feedback` call `CreateDatasetDialog` uses), then
 * kicks off an optimize attempt against a prompt the user names explicitly.
 *
 * A feedback row only carries `traceId`/`spanId` (see `Feedback` in
 * `api/types.ts`) — there is no field, and no endpoint, that resolves a
 * feedback row (or the `promptVersionId` a linked span may carry) back to
 * its owning prompt id. Rather than guess at an inference path with no data
 * to support it — silently optimizing the WRONG prompt would be a real
 * footgun — this dialog asks the user to pick the target prompt and models
 * explicitly, the same explicit-picker pattern `ExperimentConfigPage` already
 * uses for prompt/model selection.
 */
export function ImproveFromFeedbackDialog({ open, onOpenChange, feedbackIds, onStarted }: ImproveFromFeedbackDialogProps) {
  const navigate = useNavigate();
  const createDataset = useCreateDatasetFromFeedback();
  const [promptSearch, setPromptSearch] = useState('');
  const [promptId, setPromptId] = useState('');
  const [alias, setAlias] = useState('');
  const [models, setModels] = useState<Set<string>>(new Set());
  const [judgeModel, setJudgeModel] = useState('');
  const [judgePrompt, setJudgePrompt] = useState<{ id: string; name: string } | null>(null);
  const [draftCount, setDraftCount] = useState(DEFAULT_DRAFT_COUNT);
  const [name, setName] = useState('');
  const [overallFeedback, setOverallFeedback] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [mismatchWarning, setMismatchWarning] = useState<{ runId: string; warning: NonNullable<StartRunResponse['prompt_mismatch_warning']> } | null>(null);
  // The dataset an earlier, refused attempt created, so a retry reuses it (issue #692).
  const [attemptDataset, setAttemptDataset] = useState<AttemptDataset | null>(null);

  const allPrompts = useAllPrompts();
  const prompts = useMemo(
    () => filterPrompts(allPrompts.data ?? [], promptSearch),
    [allPrompts.data, promptSearch],
  );
  const gatewayModels = useModels('chat', { hideFree: true });
  const optimize = useOptimize(promptId || 'unset');
  const aliases = useAliases(promptId);
  const judgeHasNoVersion = useJudgePromptHasNoVersion(judgePrompt);

  useEffect(() => {
    if (open) {
      setPromptSearch('');
      setPromptId('');
      setAlias('');
      setModels(new Set());
      setJudgeModel('');
      setJudgePrompt(null);
      setDraftCount(DEFAULT_DRAFT_COUNT);
      setName('');
      setOverallFeedback('');
      setError(null);
      setSubmitting(false);
      setMismatchWarning(null);
      setAttemptDataset(null);
    }
  }, [open]);

  function toggleModel(name: string, checked: boolean) {
    setModels((cur) => {
      const next = new Set(cur);
      if (checked) next.add(name);
      else next.delete(name);
      return next;
    });
  }

  async function handleSubmit() {
    const trimmedName = name.trim();
    if (!trimmedName) {
      setError('Name is required.');
      return;
    }
    if (!promptId) {
      setError('Pick the prompt to improve.');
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
    setSubmitting(true);
    try {
      const dataset = await datasetForAttempt(
        attemptDataset,
        { name: trimmedName, overall_feedback: overallFeedback.trim() || undefined, feedback_ids: feedbackIds },
        (body) => createDataset.mutateAsync(body),
      );
      setAttemptDataset(dataset);
      const result = await optimize.mutateAsync({
        dataset_id: dataset.id,
        models: [...models],
        judge_model: judgeModel,
        ...(judgePrompt ? { judge_prompt_id: judgePrompt.id } : {}),
        draft_count: draftCount,
        ...(alias ? { alias } : {}),
      });
      onStarted?.();
      if (result.prompt_mismatch_warning) {
        // Surface the warning instead of navigating away immediately — the
        // run has already started; this only tells the user their dataset's
        // examples came from a different prompt (design "Prompt-mismatch
        // warning" — informational, never blocking).
        setMismatchWarning({ runId: result.run_id, warning: result.prompt_mismatch_warning });
        setSubmitting(false);
        return;
      }
      onOpenChange(false);
      navigate(`/evaluations/runs/${result.run_id}`);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not start the optimize run.');
      setSubmitting(false);
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="Improve from feedback"
      description={`Builds a dataset from ${feedbackIds.length} selected feedback row${feedbackIds.length === 1 ? '' : 's'}, then drafts and runs candidate rewrites against it.`}
    >
      <div className="flex flex-col gap-4">
        <Field label="Dataset name" htmlFor="improve-dataset-name">
          <Input
            id="improve-dataset-name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="regression-suite"
            autoFocus
          />
        </Field>

        <Field label="Overall feedback" htmlFor="improve-overall-feedback" hint="Optional. Shown to the optimizer as extra context.">
          <Textarea
            id="improve-overall-feedback"
            rows={3}
            value={overallFeedback}
            onChange={(e) => setOverallFeedback(e.target.value)}
            placeholder="What these examples have in common."
          />
        </Field>

        <Field label="Prompt to improve" htmlFor="improve-prompt-search" hint="Which prompt's version the optimizer should rewrite.">
          <div className="flex flex-col gap-2">
            <Input
              id="improve-prompt-search"
              value={promptSearch}
              onChange={(e) => setPromptSearch(e.target.value)}
              placeholder="Search prompts…"
            />
            <Select
              aria-label="Prompt to improve"
              value={promptId}
              onChange={(e) => setPromptId(e.target.value)}
              disabled={allPrompts.isLoading}
            >
              <option value="">{allPrompts.isLoading ? 'Loading…' : 'Select a prompt'}</option>
              {prompts.map((p) => (
                <option key={p.id} value={p.id}>{p.name}</option>
              ))}
            </Select>
          </div>
        </Field>

        {promptId && (
          <Field label="Baseline alias" htmlFor="improve-alias" hint="Which version to compare candidates against. Leave unset to use production, falling back to the latest committed version if there's no production alias yet.">
            <Select
              aria-label="Baseline alias"
              id="improve-alias"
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

        <Field
          label="Test the rewrites on"
          hint="One set of rewrites is written, not one per model. Each rewrite, plus the baseline, is then run against every model you tick here."
        >
          {gatewayModels.isLoading ? (
            <p className="text-[13px] text-muted">Loading…</p>
          ) : (gatewayModels.data ?? []).length === 0 ? (
            <StoredKeyRequired compact feature="The optimizer" />
          ) : (
            <ModelCheckboxList
              models={gatewayModels.data ?? []}
              selected={models}
              onToggle={toggleModel}
              idPrefix="improve-model"
              data-testid="improve-model-checkboxes"
            />
          )}
        </Field>

        <DraftCountField id="improve-draft-count" value={draftCount} onChange={setDraftCount} />

        <JudgeModelField
          id="improve-judge-model"
          value={judgeModel}
          onChange={setJudgeModel}
          grades="every rewrite and the baseline"
        />

        {/* No coverage warning here: the dataset does not exist until submit. */}
        <JudgePromptField
          id="improve-judge-prompt"
          value={judgePrompt}
          onChange={setJudgePrompt}
          newPromptName={name.trim() ? `${name.trim()} judge` : 'Feedback judge'}
          grades="every rewrite and the baseline"
        />

        {mismatchWarning && (
          <p className="text-[13px] text-warn">
            Heads up: this dataset's examples came from{' '}
            {mismatchWarning.warning.mismatched_prompts.map((p) => `"${p.name}" (${p.example_count})`).join(', ')}, not the
            prompt you picked. The run has started anyway —{' '}
            <Link to={`/evaluations/runs/${mismatchWarning.runId}`} className="underline">
              open it
            </Link>{' '}
            if this wasn't intentional.
          </p>
        )}

        {error && <p className="text-[13px] text-danger">{error}</p>}
      </div>

      <DialogFooter>
        <Button variant="ghost" onClick={() => onOpenChange(false)}>
          Cancel
        </Button>
        {/* After a mismatch warning the run has started; a second click would start another. */}
        <Button
          variant="primary"
          disabled={submitting || (judgeHasNoVersion && !mismatchWarning)}
          onClick={mismatchWarning ? () => navigate(`/evaluations/runs/${mismatchWarning.runId}`) : handleSubmit}
        >
          {submitting ? 'Starting…' : mismatchWarning ? 'Open run' : 'Improve'}
        </Button>
      </DialogFooter>
    </Dialog>
  );
}
