import type { ParamRow } from './param-schema';

/** What {@link argumentsFromTestValues} returns: the call's arguments, or why it cannot be sent. */
export type TestArgumentsResult = { ok: true; args: Record<string, unknown> } | { ok: false; message: string };

/**
 * Turns the text typed into the tool page's Test request fields into the arguments a model
 * would send. Every field is a text box, so numbers and booleans arrive as strings and are
 * converted to their JSON type here; the server checks the result against the version's
 * schema again, so this only catches what a person can fix before pressing Send.
 *
 * @param rows - The version's parameters, from `schemaToRows`. Blank-named rows are skipped.
 * @param values - Typed text per parameter name. A missing or blank value means "not given".
 * @returns `{ ok: true, args }` with optional blanks left out, or `{ ok: false, message }` for
 *   the first required field left empty or number field that does not parse.
 */
export function argumentsFromTestValues(rows: ParamRow[], values: Record<string, string>): TestArgumentsResult {
  const args: Record<string, unknown> = {};
  for (const r of rows) {
    if (!r.name) continue;
    const raw = (values[r.name] ?? '').trim();
    if (raw === '') {
      if (r.required) return { ok: false, message: `Fill in "${r.name}": the tool requires it.` };
      continue;
    }
    if (r.type === 'number' || r.type === 'integer') {
      const n = Number(raw);
      if (r.type === 'integer' && !Number.isInteger(n)) {
        return { ok: false, message: `"${r.name}" must be a whole number.` };
      }
      if (!Number.isFinite(n)) return { ok: false, message: `"${r.name}" must be a number.` };
      args[r.name] = n;
    } else if (r.type === 'boolean') {
      args[r.name] = raw === 'true';
    } else {
      args[r.name] = raw;
    }
  }
  return { ok: true, args };
}

/**
 * The hint under the HTTP executor's URL field. The executor fills `{{arg.NAME}}` in the URL
 * (percent-encoded) but never `{{secret.NAME}}`, which would put a secret in the request line,
 * so the hint says both. The example uses the form's own first parameter, so it can be copied.
 *
 * @param rows - The parameter rows currently in the form.
 * @returns One sentence of hint text.
 */
export function urlArgumentHint(rows: ParamRow[]): string {
  const name = rows.find((r) => r.name.trim())?.name.trim() ?? 'id';
  return `Put a parameter in the address as {{arg.NAME}}, e.g. https://api.example.com/v1/{{arg.${name}}}. Secrets are not allowed in the URL: send them in a header.`;
}
