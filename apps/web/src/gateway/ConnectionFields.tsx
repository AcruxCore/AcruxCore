import type { ProviderKind } from '@/api';
import { Field, Input, Select, Textarea } from '@/ui';
import { PROVIDER_LABELS } from './format';
import { parseHeaderLines } from './connection-headers';
import type { ConnectionFormValues } from './connection-form';

const PROVIDERS: ProviderKind[] = ['openai', 'anthropic', 'gemini', 'runware', 'openai_compatible', 'jina', 'cohere'];

export interface ConnectionFieldsProps {
  value: ConnectionFormValues;
  onChange: (next: ConnectionFormValues) => void;
  /** An edit shows the provider as fixed and lets the key field stay empty. */
  editing: boolean;
}

/**
 * The credential form's fields: provider, label, key, and for an OpenAI-compatible endpoint its
 * base URL and extra headers. Used by the credential dialog and by the unlock screen, so both
 * save a key the same way.
 */
export function ConnectionFields({ value, onChange, editing }: ConnectionFieldsProps) {
  const set = (patch: Partial<ConnectionFormValues>) => onChange({ ...value, ...patch });
  const { provider } = value;
  const needsBaseUrl = provider === 'openai_compatible';
  const parsedHeaders = parseHeaderLines(value.headerText);

  return (
    <div className="flex flex-col gap-3">
      <Field label="Provider" htmlFor="conn-provider">
        {editing ? (
          <div className="rounded-md border border-line bg-elevated px-3 py-2 font-mono text-[13px] text-muted">
            {PROVIDER_LABELS[provider]} · immutable
          </div>
        ) : (
          <Select id="conn-provider" value={provider} onChange={(e) => set({ provider: e.target.value as ProviderKind })}>
            {PROVIDERS.map((p) => (
              <option key={p} value={p}>
                {PROVIDER_LABELS[p]}
              </option>
            ))}
          </Select>
        )}
      </Field>

      <Field label="Label" htmlFor="conn-label" hint="A name you'll recognize, e.g. “OpenAI Prod”.">
        <Input id="conn-label" value={value.label} onChange={(e) => set({ label: e.target.value })} placeholder="OpenAI Prod" />
      </Field>

      <Field
        label={editing ? 'API key' : 'Provider API key'}
        htmlFor="conn-key"
        hint={
          editing
            ? 'Leave blank to keep the current key.'
            : provider === 'runware'
              ? 'Calls go to api.runware.ai. Every Runware chat model is listed when you add a model.'
              : provider === 'jina' || provider === 'cohere'
                ? 'For reranking knowledge-base search, billed to this key. Register a rerank model on it next.'
                : undefined
        }
      >
        <Input
          id="conn-key"
          type="password"
          value={value.apiKey}
          onChange={(e) => set({ apiKey: e.target.value })}
          placeholder={editing ? '•••• keep current' : 'sk-…'}
          autoComplete="off"
        />
      </Field>

      {needsBaseUrl && (
        <Field label="Base URL" htmlFor="conn-baseurl" hint="Required for OpenAI-compatible endpoints (OpenRouter, Together, local, …).">
          <Input
            id="conn-baseurl"
            value={value.baseUrl}
            onChange={(e) => set({ baseUrl: e.target.value })}
            placeholder="https://openrouter.ai/api/v1"
          />
        </Field>
      )}

      {needsBaseUrl && (
        <Field
          label="Extra headers (optional)"
          htmlFor="conn-headers"
          error={parsedHeaders.ok ? undefined : parsedHeaders.error}
          hint="Sent on every call, one Name: value per line, for providers that require their own header. Stored in plain text, so never put a key here."
        >
          <Textarea
            id="conn-headers"
            value={value.headerText}
            onChange={(e) => set({ headerText: e.target.value })}
            placeholder="x-opencode-session: my-app"
            rows={2}
            className="font-mono text-[13px]"
            spellCheck={false}
          />
        </Field>
      )}
    </div>
  );
}
