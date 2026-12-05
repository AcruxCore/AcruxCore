import { useEffect, useState } from 'react';
import type { GatewayModel, QuerySettings } from '@/api';
import { Field, Input, Select } from '@/ui';
import { noModelsOfKindHint } from '@/gateway/model-kind';
import type { CardErrors } from '../agent-format';
import { LockNotice } from '@/plan/LockNotice';

/** Why the reranker and the decision model are off on the free plan, with the lock line. */
export const RERANK_LOCK_REASON = 'Rerank and decision models are not on the free plan. Connect your own provider key to use this.';

export interface QuerySettingsFieldsProps {
  /** Prefix for the inputs' ids, unique per card. */
  idPrefix: string;
  value: QuerySettings;
  onChange: (next: QuerySettings) => void;
  /** The team's decision models, offered as the decision model. */
  models: GatewayModel[];
  /** The team's rerank models (on its own Jina, Cohere or OpenRouter connection), offered as the reranker. */
  rerankModels: GatewayModel[];
  /** A save error to show under the field it is about. */
  errors?: CardErrors;
  /** On the free plan: the reranker and the decision model show, turned off, with the reason. */
  locked?: boolean;
}

/**
 * How an agent searches one documents base, in the order the search runs: fetch the
 * closest chunks, reorder them with a reranker, then let a decision model drop the ones it
 * rates as not relevant. The threshold shows only once a decision model is chosen.
 */
export function QuerySettingsFields({ idPrefix, value, onChange, models, rerankModels, errors, locked = false }: QuerySettingsFieldsProps) {
  const set = (patch: Partial<QuerySettings>) => onChange({ ...value, ...patch });

  return (
    <div className="grid gap-4 sm:grid-cols-3">
      <NumberField
        label="Results to return"
        id={`${idPrefix}-topk`}
        hint="Chunks per search, 1–20."
        invalid="Enter a whole number from 1 to 20."
        min={1}
        max={20}
        step={1}
        value={value.topK}
        isValid={(n) => Number.isInteger(n) && n >= 1 && n <= 20}
        onValid={(n) => set({ topK: n })}
      />
      <Field
        label="Reranker"
        htmlFor={`${idPrefix}-rerank`}
        error={errors?.rerank}
        hint={
          rerankModels.length === 0 && value.rerankModelId === null
            ? noModelsOfKindHint('rerank')
            : 'Reorders the closest chunks by relevance, billed to the key its model is registered on.'
        }
      >
        <Select id={`${idPrefix}-rerank`} disabled={locked} value={value.rerankModelId ?? ''} onChange={(e) => set({ rerankModelId: e.target.value || null })}>
          <option value="">Off</option>
          {rerankModels.map((m) => (
            <option key={m.id} value={m.id}>
              {m.publicName}
            </option>
          ))}
        </Select>
      </Field>
      <Field
        label="Decision model"
        htmlFor={`${idPrefix}-decider`}
        error={errors?.decider}
        hint={models.length === 0 && value.deciderModelId === null ? noModelsOfKindHint('decision') : 'Drops chunks it rates as not relevant.'}
      >
        <Select id={`${idPrefix}-decider`} disabled={locked} value={value.deciderModelId ?? ''} onChange={(e) => set({ deciderModelId: e.target.value || null })}>
          <option value="">Off</option>
          {models.map((m) => (
            <option key={m.id} value={m.id}>
              {m.publicName}
            </option>
          ))}
        </Select>
      </Field>
      {value.deciderModelId !== null && (
        <NumberField
          label="Threshold"
          id={`${idPrefix}-threshold`}
          hint="Chunks rated below this probability, 0–1, are dropped."
          invalid="Enter a number from 0 to 1."
          className="sm:col-start-3"
          min={0}
          max={1}
          step={0.05}
          value={value.deciderThreshold}
          isValid={(n) => n >= 0 && n <= 1}
          onValid={(n) => set({ deciderThreshold: n })}
        />
      )}
      {locked && (
        <div className="sm:col-span-3">
          <LockNotice reason={RERANK_LOCK_REASON} />
        </div>
      )}
    </div>
  );
}

interface NumberFieldProps {
  label: string;
  id: string;
  hint: string;
  /** Shown while the typed text is not a valid value. */
  invalid: string;
  className?: string;
  min: number;
  max: number;
  step: number;
  /** The last valid value; what a save sends. */
  value: number;
  isValid: (n: number) => boolean;
  onValid: (n: number) => void;
}

/**
 * A number input that only passes valid values up. While the text is empty or out of range
 * the field says so and the setting keeps its last valid value, so a save never sends 0 for
 * a field someone cleared; leaving the field shows that value again.
 */
function NumberField({ label, id, hint, invalid, className, min, max, step, value, isValid, onValid }: NumberFieldProps) {
  const [text, setText] = useState(String(value));
  const parsed = text.trim() === '' ? NaN : Number(text);
  const ok = Number.isFinite(parsed) && isValid(parsed);

  // Follow a value changed from outside (a reload after save).
  useEffect(() => {
    if (!(ok && parsed === value)) setText(String(value));
  }, [value]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <Field label={label} htmlFor={id} hint={hint} error={ok ? undefined : invalid} className={className}>
      <Input
        id={id}
        type="number"
        min={min}
        max={max}
        step={step}
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          const n = e.target.value.trim() === '' ? NaN : Number(e.target.value);
          if (Number.isFinite(n) && isValid(n)) onValid(n);
        }}
        onBlur={() => {
          if (!ok) setText(String(value));
        }}
      />
    </Field>
  );
}
