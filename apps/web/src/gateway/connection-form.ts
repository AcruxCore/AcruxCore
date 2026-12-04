import type { ProviderConnection, ProviderKind } from '@/api';
import { formatHeaderLines, parseHeaderLines } from './connection-headers';

/** What the credential form holds while someone types, before it becomes a request body. */
export interface ConnectionFormValues {
  provider: ProviderKind;
  label: string;
  apiKey: string;
  /** Used only by `openai_compatible`. */
  baseUrl: string;
  /** Extra headers, one `Name: value` per line; used only by `openai_compatible`. */
  headerText: string;
}

/**
 * The form's starting values: empty for a new credential, or the saved values (never the key)
 * for an edit.
 *
 * @param connection - The credential being edited, or null for a new one.
 * @param preset - Values a new credential starts with, such as OpenRouter's base URL.
 */
export function initialConnectionForm(
  connection: ProviderConnection | null,
  preset: Partial<ConnectionFormValues> = {},
): ConnectionFormValues {
  if (connection) {
    return {
      provider: connection.provider,
      label: connection.label,
      apiKey: '',
      baseUrl: String(connection.config.base_url ?? ''),
      headerText: formatHeaderLines(connection.config.headers),
    };
  }
  return { provider: 'openai', label: '', apiKey: '', baseUrl: '', headerText: '', ...preset };
}

/**
 * The `config` a save sends. A PATCH merges config, so an emptied headers field must send
 * `headers: null` to remove headers saved before.
 *
 * @param values - The form.
 * @param hadHeaders - Whether the credential being edited had headers saved.
 */
export function connectionConfig(values: ConnectionFormValues, hadHeaders: boolean): Record<string, unknown> {
  const config: Record<string, unknown> = {};
  if (values.provider !== 'openai_compatible') return config;
  if (values.baseUrl.trim()) config.base_url = values.baseUrl.trim();
  const parsed = parseHeaderLines(values.headerText);
  if (parsed.ok) {
    if (Object.keys(parsed.headers).length > 0) config.headers = parsed.headers;
    else if (hadHeaders) config.headers = null;
  }
  return config;
}

/**
 * @param values - The form.
 * @param editing - An edit may leave the key empty, which keeps the stored key.
 * @returns True when a save would pass the form's own checks.
 */
export function canSaveConnection(values: ConnectionFormValues, editing: boolean): boolean {
  const needsBaseUrl = values.provider === 'openai_compatible';
  return (
    values.label.trim().length > 0 &&
    (editing || values.apiKey.trim().length > 0) &&
    (!needsBaseUrl || (values.baseUrl.trim().length > 0 && parseHeaderLines(values.headerText).ok))
  );
}
