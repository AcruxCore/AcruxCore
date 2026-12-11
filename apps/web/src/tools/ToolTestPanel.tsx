import { useEffect, useMemo, useState } from 'react';
import { ApiError, executeTool, useToolVersion, type ExecuteResult } from '@/api';
import { Badge, Button, Field, Input, MonoBlock, Select, Spinner, Textarea } from '@/ui';
import { schemaToRows } from './param-schema';
import { argumentsFromTestValues } from './test-request';

export interface ToolTestPanelProps {
  toolId: string;
  /** Every committed version number, newest first. */
  versionNumbers: number[];
  /** The version selected when the panel opens: production's, else the newest. */
  defaultVersion: number;
}

/**
 * "Test request" on the tool page: pick a version, type a value for each parameter, and
 * see the HTTP status and the reply the model would get, without going through a chat.
 *
 * It calls the same `POST /tools/:id/execute` an agent run uses, so the request is real
 * (secrets, transforms, failure checks all apply) and is recorded as a tool span like any
 * other call. A `client` version has nothing to run server-side, so the panel says where
 * to test it instead of offering a button that can only fail.
 *
 * @param toolId - The tool's id.
 * @param versionNumbers - Versions offered in the picker, newest first.
 * @param defaultVersion - The version picked on open.
 * @returns The panel, or a short note for a `client` version.
 */
export function ToolTestPanel({ toolId, versionNumbers, defaultVersion }: ToolTestPanelProps) {
  const [versionNumber, setVersionNumber] = useState(defaultVersion);
  const version = useToolVersion(toolId, versionNumber);
  // `null` when the schema has something the row table cannot show (enum, nested object…):
  // the panel then takes the arguments as raw JSON, the same fallback the New-version dialog uses.
  const rows = useMemo(
    () => (version.data ? schemaToRows(version.data.parametersSchema) : []),
    [version.data],
  );
  const [values, setValues] = useState<Record<string, string>>({});
  const [jsonText, setJsonText] = useState('{}');
  const [problem, setProblem] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [outcome, setOutcome] = useState<ExecuteResult | null>(null);

  // A result belongs to the version that produced it; switching versions clears it.
  useEffect(() => {
    setOutcome(null);
    setProblem(null);
  }, [versionNumber]);

  async function send() {
    let args: Record<string, unknown>;
    if (rows === null) {
      try {
        const parsed: unknown = JSON.parse(jsonText);
        if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) throw new Error();
        args = parsed as Record<string, unknown>;
      } catch {
        setProblem('Arguments must be a JSON object, e.g. {"id": "42"}.');
        return;
      }
    } else {
      const built = argumentsFromTestValues(rows, values);
      if (!built.ok) {
        setProblem(built.message);
        return;
      }
      args = built.args;
    }
    setProblem(null);
    setSending(true);
    try {
      setOutcome(await executeTool(toolId, { arguments: args, versionNumber }));
    } catch (e) {
      setOutcome(null);
      setProblem(e instanceof ApiError ? e.message : 'The test request could not be sent.');
    } finally {
      setSending(false);
    }
  }

  const executor = version.data?.executor;

  return (
    <div className="rounded-xl border border-line bg-surface p-4" data-testid="tool-test-panel">
      <div className="flex flex-wrap items-start gap-3">
        <div className="min-w-0 flex-1">
          <p className="text-[13px] font-medium text-ink">Test request</p>
          <p className="mt-0.5 text-[12px] text-faint">
            Call the tool with values you choose and see what the model would get back. The call is
            real and shows in your traces.
          </p>
        </div>
        {versionNumbers.length > 1 && (
          <Select
            aria-label="Version to test"
            className="w-24 flex-none"
            value={versionNumber}
            onChange={(e) => setVersionNumber(Number(e.target.value))}
          >
            {versionNumbers.map((n) => (
              <option key={n} value={n}>
                v{n}
              </option>
            ))}
          </Select>
        )}
      </div>

      {version.isLoading ? (
        <div className="mt-3">
          <Spinner />
        </div>
      ) : version.isError || !executor ? (
        <p className="mt-3 text-[12.5px] text-danger">Couldn't load v{versionNumber}.</p>
      ) : executor.type !== 'http' ? (
        <p className="mt-3 text-[12.5px] text-muted">
          v{versionNumber} runs in your own code, so test it there: AcruxCore has no request to send.
        </p>
      ) : (
        <div className="mt-3 flex flex-col gap-3">
          <p className="truncate font-mono text-[12px] text-muted">
            {executor.method ?? 'GET'} {executor.url}
          </p>

          {rows === null ? (
            <Field label="Arguments (JSON)" htmlFor="tt-json" hint="This version's parameters are too detailed for a form.">
              <Textarea
                id="tt-json"
                className="font-mono text-[12.5px]"
                rows={4}
                value={jsonText}
                onChange={(e) => setJsonText(e.target.value)}
              />
            </Field>
          ) : rows.length === 0 ? (
            <p className="text-[12.5px] text-muted">This version takes no parameters.</p>
          ) : (
            <div className="grid gap-3 sm:grid-cols-2">
              {rows.map((r) => (
                <Field
                  key={r.name}
                  label={r.name}
                  htmlFor={`tt-${r.name}`}
                  hint={[r.type, r.required ? 'required' : 'optional', r.description].filter(Boolean).join(' · ')}
                >
                  {r.type === 'boolean' ? (
                    <Select
                      id={`tt-${r.name}`}
                      value={values[r.name] ?? ''}
                      onChange={(e) => setValues({ ...values, [r.name]: e.target.value })}
                    >
                      <option value="">—</option>
                      <option value="true">true</option>
                      <option value="false">false</option>
                    </Select>
                  ) : (
                    <Input
                      id={`tt-${r.name}`}
                      inputMode={r.type === 'string' ? undefined : 'decimal'}
                      value={values[r.name] ?? ''}
                      onChange={(e) => setValues({ ...values, [r.name]: e.target.value })}
                    />
                  )}
                </Field>
              ))}
            </div>
          )}

          <div className="flex items-center gap-3">
            <Button size="sm" variant="primary" disabled={sending} onClick={send}>
              Send test request
            </Button>
            {sending && <Spinner />}
          </div>

          {problem && <p className="text-[12.5px] text-danger">{problem}</p>}

          {outcome && (
            <div className="flex flex-col gap-2" data-testid="tool-test-result">
              <div className="flex flex-wrap items-center gap-2 text-[12.5px] text-muted">
                <Badge tone={outcome.error ? 'warn' : 'prod'}>{String(outcome.status)}</Badge>
                <span>{outcome.latencyMs} ms</span>
              </div>
              {outcome.error && <p className="text-[12.5px] text-danger">{outcome.error.message}</p>}
              {outcome.warning && <p className="text-[12.5px] text-warn">{outcome.warning.message}</p>}
              <MonoBlock label="What the model gets" value={JSON.stringify(outcome.result, null, 2)} />
            </div>
          )}
        </div>
      )}
    </div>
  );
}
