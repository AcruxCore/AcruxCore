import { useEffect, useState } from 'react';
import type { LeadContact, LeadSettings } from '@/api';
import { Button, Field, Input, Select, TrashIcon, IconButton } from '@/ui';
import { MAX_LEAD_FIELDS, RESERVED_LEAD_KEYS, keyFromLabel } from './lead-field-key';

/** Props of {@link LeadCaptureSection}; the editor form owns the values. */
export interface LeadCaptureSectionProps {
  /** Whether Collect leads is on. The settings below show only while it is. */
  enabled: boolean;
  onEnabledChange: (next: boolean) => void;
  /** The form's current settings, saved or not. */
  settings: LeadSettings;
  onSettingsChange: (next: LeadSettings) => void;
  /**
   * Keys of the fields as last saved. A field with one of these keeps its key when its label
   * changes, because past leads hold their values under it.
   */
  savedKeys: string[];
  canWrite: boolean;
}

const CONTACTS: Array<{ value: LeadContact; label: string }> = [
  { value: 'email', label: 'Email' },
  { value: 'phone', label: 'Phone' },
  { value: 'either', label: 'Email or phone' },
];

/**
 * The builder's Collect leads card: the switch, the contact method and up to five custom
 * fields. They shape the built-in `capture_lead` tool; the prompt still decides when the
 * agent asks. Saved with the rest of the agent form.
 */
export function LeadCaptureSection({ enabled, onEnabledChange, settings, onSettingsChange, savedKeys, canWrite }: LeadCaptureSectionProps) {
  const keys = settings.fields.map((f) => f.key);
  const full = settings.fields.length >= MAX_LEAD_FIELDS;
  // Per row: its key is fixed. True for rows loaded from the saved agent, and for new rows
  // once a save stores them; a new row's key follows its label until then.
  const [fixed, setFixed] = useState<boolean[]>(() => settings.fields.map((f) => savedKeys.includes(f.key)));
  const savedSignature = savedKeys.join('\n');
  useEffect(() => {
    setFixed((prev) => settings.fields.map((f, i) => (prev[i] ?? false) || savedKeys.includes(f.key)));
    // Only a save changes the saved keys; re-marking on every edit would fix a new row's key
    // the moment its label happened to match a saved one.
  }, [savedSignature]);

  function setField(i: number, patch: Partial<LeadSettings['fields'][number]>) {
    onSettingsChange({ ...settings, fields: settings.fields.map((f, j) => (j === i ? { ...f, ...patch } : f)) });
  }

  return (
    <section className="flex flex-col gap-3" data-testid="lead-capture">
      <div>
        <h2 className="text-[15px] font-semibold">Collect leads</h2>
        <p className="mt-0.5 text-[12.5px] text-muted">
          The agent asks for contact details when a visitor wants a person, and saves them to the Leads tab. Your prompt decides when
          it asks; these settings decide what it saves.
        </p>
      </div>
      <label className="flex items-center gap-2 text-[13.5px] font-medium text-ink">
        <input type="checkbox" checked={enabled} onChange={(e) => onEnabledChange(e.target.checked)} data-testid="lead-capture-enabled" />
        Collect leads
      </label>

      {enabled && (
        <div className="flex flex-col gap-4 rounded-xl border border-line bg-surface p-4">
          <Field label="Contact" htmlFor="lead-contact" hint="What the agent must get before it saves a lead.">
            <Select
              id="lead-contact"
              value={settings.contact}
              onChange={(e) => onSettingsChange({ ...settings, contact: e.target.value as LeadContact })}
            >
              {CONTACTS.map((c) => (
                <option key={c.value} value={c.value}>
                  {c.label}
                </option>
              ))}
            </Select>
          </Field>

          <div className="flex flex-col gap-2">
            <div className="flex items-end gap-3">
              <div className="min-w-0">
                <h3 className="text-[13.5px] font-medium">Extra fields</h3>
                <p className="mt-0.5 text-[12px] text-muted">
                  Up to {MAX_LEAD_FIELDS}. Name and what the visitor needs are always saved.
                </p>
              </div>
              {canWrite && (
                <Button
                  type="button"
                  size="sm"
                  className="ml-auto flex-none"
                  disabled={full}
                  onClick={() => {
                    setFixed([...settings.fields.map((_, i) => fixed[i] ?? false), false]);
                    onSettingsChange({ ...settings, fields: [...settings.fields, { key: '', label: '', hint: '', required: false }] });
                  }}
                >
                  Add field
                </Button>
              )}
            </div>
            {settings.fields.length === 0 ? (
              <p className="text-[12.5px] text-faint">No extra fields.</p>
            ) : (
              settings.fields.map((f, i) => {
                const clash = RESERVED_LEAD_KEYS.includes(f.key)
                  ? `"${f.key}" is always saved; use another label.`
                  : f.key && keys.indexOf(f.key) !== i
                    ? 'Another field has this name.'
                    : null;
                return (
                  <div key={i} className="grid gap-2 rounded-lg border border-line-soft p-3 sm:grid-cols-[1fr_1.6fr_auto_auto]" data-testid="lead-field">
                    <Field label="Label" htmlFor={`lead-field-label-${i}`} hint={f.key ? `Saved as ${f.key}` : undefined} error={clash ?? undefined}>
                      <Input
                        id={`lead-field-label-${i}`}
                        value={f.label}
                        maxLength={60}
                        placeholder="Company"
                        onChange={(e) => setField(i, fixed[i] ? { label: e.target.value } : { label: e.target.value, key: keyFromLabel(e.target.value) })}
                      />
                    </Field>
                    <Field label="What the agent should ask for" htmlFor={`lead-field-hint-${i}`}>
                      <Input
                        id={`lead-field-hint-${i}`}
                        value={f.hint}
                        maxLength={200}
                        placeholder="The visitor's company name."
                        onChange={(e) => setField(i, { hint: e.target.value })}
                      />
                    </Field>
                    <label className="flex items-center gap-1.5 self-center pt-5 text-[12.5px] text-muted">
                      <input type="checkbox" checked={f.required} onChange={(e) => setField(i, { required: e.target.checked })} />
                      Required
                    </label>
                    {canWrite && (
                      <IconButton
                        type="button"
                        aria-label={`Remove ${f.label || 'field'}`}
                        className="self-center pt-5"
                        onClick={() => {
                          setFixed(fixed.filter((_, j) => j !== i));
                          onSettingsChange({ ...settings, fields: settings.fields.filter((_, j) => j !== i) });
                        }}
                      >
                        <TrashIcon />
                      </IconButton>
                    )}
                  </div>
                );
              })
            )}
          </div>
        </div>
      )}
    </section>
  );
}
