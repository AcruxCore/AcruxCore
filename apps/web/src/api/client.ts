/** Base path for the versioned API. Served same-origin via the Vite dev proxy. */
const BASE = '/api/v1';

/**
 * A typed error thrown for any non-2xx API response.
 *
 * Carries the API's `error.code` and `message`, the HTTP `status`, and any
 * extra fields the endpoint returned (e.g. `missing[]` on a render 400).
 */
export class ApiError extends Error {
  readonly code: string;
  readonly status: number;
  readonly extra: Record<string, unknown>;

  constructor(
    status: number,
    code: string,
    message: string,
    extra: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.extra = extra;
  }
}

/** Called with every {@link ApiError} a request produces; see {@link addApiErrorListener}. */
export type ApiErrorListener = (err: ApiError) => void;

const errorListeners = new Set<ApiErrorListener>();

/**
 * Hears every API error, wherever it was caught, for a notice that is about the account rather
 * than one screen (the free models' pause banner).
 *
 * @param cb - Called with each error, after it is built and before it is thrown.
 * @returns A function that removes the listener.
 */
export function addApiErrorListener(cb: ApiErrorListener): () => void {
  errorListeners.add(cb);
  return () => {
    errorListeners.delete(cb);
  };
}

/**
 * Passes an error to every listener. {@link api} and {@link responseError} call it; a stream that
 * reports a failure inside its body (an agent run's final event) calls it too.
 *
 * @param err - The error to report.
 */
export function notifyApiError(err: ApiError): void {
  for (const cb of errorListeners) cb(err);
}

/** Optional hook invoked whenever a request returns 401, for global sign-out. */
let onUnauthorized: (() => void) | null = null;

/**
 * Register a callback fired on any 401 response (used by AuthProvider to clear
 * state and redirect to login).
 *
 * @param cb - Handler to run on 401, or `null` to clear.
 */
export function setUnauthorizedHandler(cb: (() => void) | null): void {
  onUnauthorized = cb;
}

/**
 * Turns a non-2xx response into an {@link ApiError}, for the few requests that cannot go
 * through {@link api} (a streamed run, a multipart upload). Fires the global unauthorized
 * handler on a 401 exactly as `api()` does, so an expired session signs out everywhere, and
 * keeps the envelope's extra fields (`missing[]` and the like) on `ApiError.extra`.
 *
 * Consumes the response body. A body that is not JSON (a proxy's HTML 413 or 502 page)
 * yields code `UNKNOWN` with a status-based message instead of a parse error.
 *
 * @param res - A response with `ok === false`.
 * @param fallback - The message prefix when the body carries none, e.g. `Run failed`.
 * @returns The error to throw.
 */
export async function responseError(res: Response, fallback = 'Request failed'): Promise<ApiError> {
  if (res.status === 401 && onUnauthorized) onUnauthorized();
  const text = await res.text().catch(() => '');
  let data: unknown;
  try {
    data = text ? JSON.parse(text) : undefined;
  } catch {
    data = undefined;
  }
  const err = ((data as { error?: unknown } | undefined)?.error ?? {}) as { code?: string; message?: string; [k: string]: unknown };
  const { code, message, ...extra } = err;
  const error = new ApiError(res.status, code || 'UNKNOWN', message || `${fallback} (${res.status})`, extra);
  notifyApiError(error);
  return error;
}

/** A single query-param value: scalar, a repeatable array, or a bracket-notation object. */
export type ApiQueryValue = string | number | string[] | Record<string, string> | undefined;
/** The full query-param map accepted by {@link api}. */
export type ApiQuery = Record<string, ApiQueryValue>;

interface RequestOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  body?: unknown;
  query?: ApiQuery;
}

/**
 * Perform a JSON API request against `/api/v1`.
 *
 * Authentication rides along as the httpOnly session cookie — nothing is
 * attached here. On a non-2xx response
 * the `{ error: { code, message, ...extra } }` envelope is parsed into an
 * {@link ApiError}. A 401 additionally triggers the global unauthorized handler.
 *
 * Query serialization: scalars become `k=v`; arrays become repeated `k=v1&k=v2`
 * (matches the API's repeatable `?tags=` filter); objects become bracket-notation
 * `k[sub]=v` (matches `?metadata[env]=prod`). Empty/undefined values are dropped.
 *
 * @param path - Path beneath `/api/v1` (leading slash required), e.g. `/prompts`.
 * @param opts - Method, JSON body, and query params.
 * @returns The parsed JSON response body typed as `T` (or `undefined` for 204).
 * @throws {ApiError} On any non-2xx response.
 */
export async function api<T>(path: string, opts: RequestOptions = {}): Promise<T> {
  const { method = 'GET', body, query } = opts;

  let url = BASE + path;
  if (query) {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(query)) {
      if (v === undefined || v === '') continue;
      if (Array.isArray(v)) {
        for (const item of v) qs.append(k, item);
      } else if (typeof v === 'object') {
        for (const [subKey, subVal] of Object.entries(v)) {
          if (subVal !== undefined && subVal !== '') qs.set(`${k}[${subKey}]`, subVal);
        }
      } else {
        qs.set(k, String(v));
      }
    }
    const s = qs.toString();
    if (s) url += `?${s}`;
  }

  const headers: Record<string, string> = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';

  const res = await fetch(url, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
    // The session is an httpOnly cookie, so there is no token for this layer to
    // attach — the browser sends it. `same-origin` is already the default; it is
    // spelled out because it is now load-bearing rather than incidental.
    credentials: 'same-origin',
  });

  if (res.status === 401 && onUnauthorized) onUnauthorized();

  if (res.status === 204) return undefined as T;

  const text = await res.text();
  const data = text ? JSON.parse(text) : undefined;

  if (!res.ok) {
    const err = (data && data.error) || {};
    const { code, message, ...extra } = err as {
      code?: string;
      message?: string;
      [k: string]: unknown;
    };
    const error = new ApiError(
      res.status,
      code || 'UNKNOWN',
      message || `Request failed (${res.status})`,
      extra,
    );
    notifyApiError(error);
    throw error;
  }

  return data as T;
}
