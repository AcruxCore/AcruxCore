import type { Agent } from 'undici';
import type { ProviderKind } from '../connections/connections.types';
import { ProviderAdapter, ProviderError, GATEWAY_TIMEOUT_MS, summarizeProviderDetail, parseRetryAfter, OWN_TIMEOUT_CODE } from './adapter';
import { providerCallSignal } from './timeout';
import type { ChatMessage, EmbedRequest, EmbedResponse, NormalizedRequest, NormalizedResponse, ProviderCredentials, StreamChunk } from './types';
import { postProviderJson, readJsonBody } from './post-provider-json';
import { estimateTokens } from './token-estimate';
import { isAnthropicModel } from './models';
import { parseSseStream } from './sse-parse';
import { guardedFetch } from './guarded-fetch';
import { parseDsmlToolCalls } from './dsml-tool-calls';

/** One SSE frame from the OpenAI streaming API (`chat.completion.chunk`). */
interface OpenAiStreamFrame {
  /** A router's in-band failure (OpenRouter): a frame with empty `choices` and this set. */
  error?: OpenAiResponseBody['error'];
  choices?: {
    delta?: {
      content?: string;
      /** Incremental tool-call deltas; fields may be partial/split across frames. */
      tool_calls?: { index?: number; id?: string; type?: 'function'; function?: { name?: string; arguments?: string } }[];
    };
    finish_reason?: string | null;
  }[];
  usage?: {
    prompt_tokens: number;
    completion_tokens: number;
    total_tokens: number;
    /** Prefix-cache detail; `cached_tokens` is a subset of `prompt_tokens`, billed at a discount. */
    prompt_tokens_details?: PromptTokensDetails | null;
    /** Reasoning detail; `reasoning_tokens` is a subset of `completion_tokens`. */
    completion_tokens_details?: { reasoning_tokens?: number } | null;
  } | null;
}

interface OpenAiResponseBody {
  /**
   * Some OpenAI-compatible routers (OpenRouter) answer a failed call with HTTP 200 and
   * `{ error }` in place of `choices`, for example when they cannot download an image URL.
   */
  error?: { message?: unknown; code?: unknown } | string;
  id: string;
  object?: string;
  created?: number;
  model: string;
  choices: {
    index: number;
    message: {
      role: string;
      content: string | null;
      tool_calls?: { id: string; type: 'function'; function: { name: string; arguments: string } }[];
    };
    finish_reason: string | null;
  }[];
  usage: {
    prompt_tokens: number;
    completion_tokens: number;
    total_tokens: number;
    /** Prefix-cache detail; `cached_tokens` is a subset of `prompt_tokens`, billed at a discount. */
    prompt_tokens_details?: PromptTokensDetails | null;
    /** Reasoning detail; `reasoning_tokens` is a subset of `completion_tokens`. */
    completion_tokens_details?: { reasoning_tokens?: number } | null;
  };
}

/**
 * Prefix-cache detail on `usage`. Both counts are subsets of `prompt_tokens`. OpenAI sends only
 * `cached_tokens`; OpenRouter adds `cache_write_tokens` for an Anthropic model.
 */
interface PromptTokensDetails {
  cached_tokens?: number;
  cache_write_tokens?: number;
}

/**
 * Narrows `prompt_tokens_details` to the two fields we bill on.
 *
 * Returns only the counts above zero rather than `{ cached_tokens: 0 }`, so `usage` keeps the
 * exact shape it had before prefix caching existed for every provider that does not send the
 * detail block.
 */
function cachedTokens(
  details: PromptTokensDetails | null | undefined,
): { cached_tokens?: number; cache_write_tokens?: number } {
  const out: { cached_tokens?: number; cache_write_tokens?: number } = {};
  const cached = details?.cached_tokens;
  const written = details?.cache_write_tokens;
  if (typeof cached === 'number' && cached > 0) out.cached_tokens = cached;
  if (typeof written === 'number' && written > 0) out.cache_write_tokens = written;
  return out;
}

/**
 * The reasoning count from `completion_tokens_details`, only when above zero — the same
 * rule as {@link cachedTokens}, so a non-reasoning model's `usage` keeps its old shape.
 */
function reasoningTokens(details: { reasoning_tokens?: number } | null | undefined): { reasoning_tokens?: number } {
  const n = details?.reasoning_tokens;
  return typeof n === 'number' && n > 0 ? { reasoning_tokens: n } : {};
}

/** Gemini's own OpenAI-compatible endpoint, the one OpenAI-format upstream that reads
 * `tool_calls[].extra_content` (its thought signature) and needs it back. */
const GEMINI_OPENAI_HOST = 'generativelanguage.googleapis.com';

/**
 * Puts a message's `cache_control` marker where the upstream expects it, or removes it.
 *
 * It also drops `tool_calls[].extra_content`, a Gemini thought signature from an earlier
 * turn, unless the upstream is Gemini's own OpenAI-compatible endpoint: other OpenAI-format
 * servers do not know the field, and strict ones reject it.
 *
 * Anthropic models behind an OpenAI-shaped API (OpenRouter) read the marker only from inside a
 * content block, so a marked string becomes `[{ type: 'text', text, cache_control }]`. Every other
 * model gets the marker stripped: OpenAI rejects unknown message fields, and a server such as vLLM
 * may reject a content-block array — the same prompt version must still run there (issue #552).
 */
function toWireMessage(m: ChatMessage, anthropicModel: boolean, keepExtraContent: boolean): Record<string, unknown> {
  const { cache_control, ...rest } = m;
  if (rest.tool_calls && !keepExtraContent) {
    rest.tool_calls = rest.tool_calls.map(({ extra_content: _dropped, ...call }) => call);
  }
  if (!cache_control || !anthropicModel || m.content === null) return rest;
  if (typeof m.content !== 'string') {
    const parts = m.content.map((p) => ({ ...p }));
    Object.assign(parts[parts.length - 1]!, { cache_control });
    return { ...rest, content: parts };
  }
  return { ...rest, content: [{ type: 'text', text: m.content, cache_control }] };
}

/**
 * Builds the error for a 2xx reply that carries no `choices`.
 *
 * The body's own `error.code`, when it is a 4xx number, is the status the caller should see: it
 * is the router saying the request was wrong (an image link it could not fetch), so retrying or
 * falling back would not help. Anything else is a bad gateway.
 */
function errorFromSuccessBody(data: { error?: OpenAiResponseBody['error'] }, label: string): ProviderError {
  const code = typeof data.error === 'object' ? data.error?.code : undefined;
  const status = typeof code === 'number' && code >= 400 && code < 500 ? code : 502;
  const detail = summarizeProviderDetail(JSON.stringify({ error: data.error }));
  console.error(`${label} upstream returned no choices:`, JSON.stringify(data.error ?? null).slice(0, 500));
  return new ProviderError(
    `${label} request failed: the upstream answered 200 with no completion`,
    status,
    undefined,
    status === 429 || status >= 500,
    detail,
  );
}

const DEFAULT_OPENAI_BASE_URL = 'https://api.openai.com/v1';

/**
 * Runware's OpenAI-format API. A `runware` connection always calls this host: a stored
 * `config.base_url` is ignored, as on an `anthropic` connection, so the key can only ever be
 * sent to Runware.
 */
export const RUNWARE_BASE_URL = 'https://api.runware.ai/v1';

/** The provider kinds this adapter serves. */
type OpenAiWireKind = Extract<ProviderKind, 'openai' | 'openai_compatible' | 'runware'>;

/** How one OpenAI-format provider differs from OpenAI itself. */
export interface OpenAiAdapterOptions {
  /** The name error messages use. Defaults to `OpenAI`. */
  label?: string;
  /**
   * A host every call goes to, whatever `config.base_url` the connection stores. Being fixed
   * and public, it needs no per-request SSRF guard.
   */
  fixedBaseUrl?: string;
}

function hostOf(url: string): string | undefined {
  try {
    return new URL(url).hostname;
  } catch {
    return undefined;
  }
}

/**
 * Adapter for the OpenAI Chat Completions wire format. Because our canonical shape
 * IS the OpenAI shape, request and response are near passthroughs. The same class
 * serves `openai_compatible` providers (Groq, Together, Ollama, …) by requiring a
 * caller-supplied `baseUrl`, and `runware` by fixing the base URL to Runware's host.
 */
export class OpenAiAdapter implements ProviderAdapter {
  readonly provider: OpenAiWireKind;
  /** The name error messages use, e.g. `Runware` on a Runware connection. */
  private readonly label: string;
  /** The host every call goes to, when the provider has only one. */
  private readonly fixedBaseUrl: string | undefined;
  /** Every modelled field is sent: the canonical request is already OpenAI-shaped. */
  readonly unsentParams: ReadonlyArray<keyof NormalizedRequest> = [];

  /**
   * @param provider - `'openai'` (default base URL), `'openai_compatible'` (baseUrl required)
   *   or `'runware'`.
   * @param options - The provider's label and fixed host, if any.
   */
  constructor(provider: OpenAiWireKind = 'openai', options: OpenAiAdapterOptions = {}) {
    this.provider = provider;
    this.label = options.label ?? 'OpenAI';
    this.fixedBaseUrl = options.fixedBaseUrl;
  }

  /**
   * Resolve the base URL for this connection, enforcing the openai_compatible
   * requirement of an explicit base URL.
   * @returns The base URL, and whether it is the connection's own (custom) one, which needs the
   *   SSRF-guarded fetch.
   * @throws {ProviderError} 502 MISSING_BASE_URL when openai_compatible lacks a base URL.
   */
  private resolveBaseUrl(creds: ProviderCredentials): { baseUrl: string; custom: boolean } {
    if (this.fixedBaseUrl) return { baseUrl: this.fixedBaseUrl, custom: false };
    if (this.provider === 'openai_compatible' && !creds.baseUrl) {
      throw new ProviderError('openai_compatible connection is missing base_url', 502, 'MISSING_BASE_URL', false);
    }
    return {
      baseUrl: (creds.baseUrl ?? DEFAULT_OPENAI_BASE_URL).replace(/\/+$/, ''),
      custom: creds.baseUrl !== undefined,
    };
  }

  /** Build the shared OpenAI request body (model + messages + sampling params). */
  private buildPayload(req: NormalizedRequest, baseUrl: string): Record<string, unknown> {
    // Native OpenAI never takes the marker, whatever the model is called. Runware, like
    // OpenRouter, serves Claude (`anthropic-claude-…`) and accepts the marker in a content block.
    const anthropicModel = this.provider !== 'openai' && isAnthropicModel(req.model);
    const keepExtraContent = hostOf(baseUrl) === GEMINI_OPENAI_HOST;
    const payload: Record<string, unknown> = {
      model: req.model,
      messages: req.messages.map((m) => toWireMessage(m, anthropicModel, keepExtraContent)),
    };
    if (req.temperature !== undefined) payload['temperature'] = req.temperature;
    if (req.max_tokens !== undefined) {
      // Real OpenAI renamed max_tokens → max_completion_tokens; the new key is
      // accepted on every chat model and required by reasoning families
      // (o1/o3/o4-mini/gpt-5), which 400 on the legacy name. Third-party
      // openai_compatible servers (Groq/Together/Ollama/…) still expect the
      // legacy name, so the wire key follows the provider boundary, not the model.
      // Runware takes the new key on every model and refuses the old one on its
      // OpenAI models (openai-gpt-5-5: 400 "Unsupported parameter"), checked 2026-11-13.
      const maxTokensKey = this.provider === 'openai_compatible' ? 'max_tokens' : 'max_completion_tokens';
      payload[maxTokensKey] = req.max_tokens;
    }
    if (req.top_p !== undefined) payload['top_p'] = req.top_p;
    if (req.stop !== undefined) payload['stop'] = req.stop;
    if (req.tools !== undefined) payload['tools'] = req.tools;
    if (req.tool_choice !== undefined) payload['tool_choice'] = req.tool_choice;
    if (req.response_format !== undefined) payload['response_format'] = req.response_format;
    if (req.reasoning_effort !== undefined) payload['reasoning_effort'] = req.reasoning_effort;
    return payload;
  }

  /**
   * @param req - Canonical request (already OpenAI-shaped).
   * @param creds - Decrypted API key and optional base URL override.
   * @param deadline - Optional caller deadline (what is left of the fallback chain's);
   *   the call ends at whichever comes first, it or GATEWAY_TIMEOUT_MS.
   * @returns Normalized (OpenAI-shaped) response.
   * @throws {ProviderError} On a non-2xx response (retriable for 429/5xx), timeout (504), or network error (502).
   */
  async chatCompletion(
    req: NormalizedRequest,
    creds: ProviderCredentials,
    deadline?: AbortSignal,
  ): Promise<NormalizedResponse> {
    const { baseUrl, custom: usesCustomBaseUrl } = this.resolveBaseUrl(creds);
    const url = `${baseUrl}/chat/completions`;

    const payload: Record<string, unknown> = { ...this.buildPayload(req, baseUrl), stream: false, ...creds.bodyFields };

    let res: Response;
    let dispatcher: Agent | undefined;
    try {
      ({ res, dispatcher } = await guardedFetch(
        url,
        {
          method: 'POST',
          headers: {
            // The connection's own headers first, so the two below can never be replaced
            // by them (they are refused at save time too). Issue #790.
            ...creds.headers,
            'Content-Type': 'application/json',
            Authorization: `Bearer ${creds.apiKey}`,
          },
          body: JSON.stringify(payload),
          signal: providerCallSignal(deadline),
        },
        usesCustomBaseUrl,
        this.label,
        GATEWAY_TIMEOUT_MS,
        // Buffered: `readJsonBody` below reads the whole body into memory.
        true,
      ));
    } catch (err) {
      if (err instanceof ProviderError) throw err;
      const isTimeout = err instanceof Error && err.name === 'TimeoutError';
      throw new ProviderError(
        isTimeout ? `${this.label} request timed out` : `${this.label} network error: ${(err as Error).message}`,
        isTimeout ? 504 : 502,
        isTimeout ? OWN_TIMEOUT_CODE : 'network_error',
        true,
      );
    }

    try {
      if (!res.ok) {
        const detail = await res.text().catch(() => '');
        console.error(`${this.label} upstream error ${res.status}:`, detail);
        throw new ProviderError(
          `${this.label} request failed with status ${res.status}`,
          res.status,
          undefined,
          res.status === 429 || res.status >= 500,
          summarizeProviderDetail(detail),
          parseRetryAfter(res.headers),
        );
      }

      const data = (await readJsonBody(res, this.label)) as OpenAiResponseBody;
      if (!Array.isArray(data.choices)) throw errorFromSuccessBody(data, this.label);
      const offered = new Set((req.tools ?? []).map((t) => t.function.name));
      return {
        id: data.id,
        model: data.model,
        object: data.object ?? 'chat.completion',
        created: data.created ?? Math.floor(Date.now() / 1000),
        choices: data.choices.map((c) => {
          // A DeepSeek upstream can write its tool calls as DSML text (issue #929).
          const dsml = c.message.tool_calls?.length || !c.message.content ? null : parseDsmlToolCalls(c.message.content, offered);
          if (dsml) {
            return {
              index: c.index,
              message: { role: 'assistant' as const, content: dsml.content, tool_calls: dsml.toolCalls },
              finish_reason: 'tool_calls',
            };
          }
          return {
            index: c.index,
            message: {
              role: 'assistant' as const,
              content: c.message.content ?? '',
              ...(c.message.tool_calls ? { tool_calls: c.message.tool_calls } : {}),
            },
            finish_reason: c.finish_reason,
          };
        }),
        usage: {
          prompt_tokens: data.usage.prompt_tokens,
          completion_tokens: data.usage.completion_tokens,
          total_tokens: data.usage.total_tokens,
          ...cachedTokens(data.usage.prompt_tokens_details),
          ...reasoningTokens(data.usage.completion_tokens_details),
        },
      };
    } finally {
      if (dispatcher) await dispatcher.close();
    }
  }

  /**
   * @param req - Canonical request (already OpenAI-shaped).
   * @param creds - Decrypted API key and optional base URL override.
   * @param signal - Optional abort signal; cancels the upstream stream on client disconnect.
   * @returns Async iterable of normalized delta chunks; the final frame carries provider usage.
   * @throws {ProviderError} On a non-2xx response before the first chunk (retriable for 429/5xx), or a network/timeout failure establishing the connection (retriable, 502/504).
   */
  async *streamChatCompletion(
    req: NormalizedRequest,
    creds: ProviderCredentials,
    signal?: AbortSignal,
  ): AsyncIterable<StreamChunk> {
    const { baseUrl, custom: usesCustomBaseUrl } = this.resolveBaseUrl(creds);
    const url = `${baseUrl}/chat/completions`;
    const payload: Record<string, unknown> = {
      ...this.buildPayload(req, baseUrl),
      stream: true,
      stream_options: { include_usage: true },
      ...creds.bodyFields,
    };

    let res: Response;
    let dispatcher: Agent | undefined;
    try {
      ({ res, dispatcher } = await guardedFetch(
        url,
        {
          method: 'POST',
          headers: {
            // The connection's own headers first, so the two below can never be replaced
            // by them (they are refused at save time too). Issue #790.
            ...creds.headers,
            'Content-Type': 'application/json',
            Authorization: `Bearer ${creds.apiKey}`,
          },
          body: JSON.stringify(payload),
          signal,
        },
        usesCustomBaseUrl,
        this.label,
      ));
    } catch (err) {
      if (err instanceof ProviderError) throw err;
      const isTimeout = err instanceof Error && err.name === 'TimeoutError';
      throw new ProviderError(
        isTimeout ? `${this.label} stream request timed out` : `${this.label} network error: ${(err as Error).message}`,
        isTimeout ? 504 : 502,
        isTimeout ? OWN_TIMEOUT_CODE : 'network_error',
        true,
      );
    }

    try {
      if (!res.ok || !res.body) {
        const detail = await res.text().catch(() => '');
        console.error(`${this.label} stream upstream error ${res.status}:`, detail);
        throw new ProviderError(
          `${this.label} stream request failed with status ${res.status}`,
          res.status,
          undefined,
          res.status === 429 || res.status >= 500,
          summarizeProviderDetail(detail),
          parseRetryAfter(res.headers),
        );
      }

      // A per-request dispatcher is closed in `finally`, so its socket is never reused and
      // a drain after [DONE] would only hold that close open.
      for await (const data of parseSseStream(res.body, signal, undefined, { drainAfterDone: !dispatcher })) {
        let frame: OpenAiStreamFrame;
        try {
          frame = JSON.parse(data) as OpenAiStreamFrame;
        } catch {
          continue; // ignore malformed keep-alive lines
        }
        if (frame.error !== undefined && !frame.choices?.length) throw errorFromSuccessBody({ error: frame.error }, this.label);
        const choice = frame.choices?.[0];
        const delta = choice?.delta?.content ?? '';
        const rawToolCalls = choice?.delta?.tool_calls;
        const finishReason = choice?.finish_reason ?? null;
        const usage = frame.usage
          ? {
              prompt_tokens: frame.usage.prompt_tokens,
              completion_tokens: frame.usage.completion_tokens,
              total_tokens: frame.usage.total_tokens,
              ...cachedTokens(frame.usage.prompt_tokens_details),
              ...reasoningTokens(frame.usage.completion_tokens_details),
            }
          : undefined;
        // Map partial OpenAI tool-call deltas to the canonical ToolCall shape (fields
        // may be split/partial across frames — id/name typically arrive on the first
        // frame for a given tool call, arguments stream in afterward).
        const toolCalls = rawToolCalls?.map((t) => ({
          id: t.id ?? '',
          type: 'function' as const,
          function: { name: t.function?.name ?? '', arguments: t.function?.arguments ?? '' },
          // Preserve the wire index so callers can correlate fragments of the same
          // parallel tool call across chunks (see canonical ToolCall.index doc).
          index: t.index,
        }));
        // Skip empty keep-alives, but always forward finish, usage, and tool-call frames.
        if (delta === '' && finishReason === null && !usage && !toolCalls) continue;
        yield { delta, finish_reason: finishReason, usage, ...(toolCalls ? { tool_calls: toolCalls } : {}) };
      }
    } finally {
      if (dispatcher) await dispatcher.close();
    }
  }

  /**
   * `POST {baseUrl}/embeddings`. Covers OpenAI and every OpenAI-compatible host
   * (OpenRouter included). The response's `data` is re-ordered by `index`, since the
   * API does not promise input order.
   *
   * @param req - Upstream model and texts.
   * @param creds - Decrypted API key, optional base URL and connection headers.
   * @param deadline - Optional extra abort signal.
   * @returns Vectors in input order and the billed prompt tokens, estimated from the texts
   *   (and marked `estimated`) when the host reports no usage.
   * @throws {ProviderError} On a provider error, or a 2xx body without a `data` list.
   */
  async embed(req: EmbedRequest, creds: ProviderCredentials, deadline?: AbortSignal): Promise<EmbedResponse> {
    const { baseUrl, custom } = this.resolveBaseUrl(creds);
    const data = (await postProviderJson(
      `${baseUrl}/embeddings`,
      { ...creds.headers, Authorization: `Bearer ${creds.apiKey}` },
      { model: req.model, input: req.input, ...creds.bodyFields },
      custom,
      this.label,
      deadline,
    )) as { data?: Array<{ index: number; embedding: number[] }>; usage?: { prompt_tokens?: number }; error?: { message?: string } };
    if (!Array.isArray(data.data) || data.data.length !== req.input.length) {
      throw new ProviderError(
        `${this.label} returned no embeddings`,
        502,
        undefined,
        false,
        data.error?.message ?? 'The response had no data list for the inputs sent.',
      );
    }
    const vectors = [...data.data].sort((a, b) => a.index - b.index).map((d) => d.embedding);
    const reported = data.usage?.prompt_tokens;
    if (typeof reported === 'number') return { vectors, usage: { promptTokens: reported } };
    // Some self-hosted and proxy embedding servers send no usage. Counting 0 would price a
    // paid model at $0 and leave TPM and budgets blind, so estimate, as for Gemini.
    const promptTokens = req.input.reduce((n, t) => n + estimateTokens(t, req.model), 0);
    return { vectors, usage: { promptTokens, estimated: true } };
  }
}

/** Singleton adapter for OpenAI proper (default base URL). */
export const openaiAdapter = new OpenAiAdapter('openai');

/** Singleton adapter for any OpenAI-wire-compatible provider (base URL required). */
export const openaiCompatibleAdapter = new OpenAiAdapter('openai_compatible');

/** Singleton adapter for Runware's OpenAI-format chat API (fixed base URL). */
export const runwareAdapter = new OpenAiAdapter('runware', { label: 'Runware', fixedBaseUrl: RUNWARE_BASE_URL });
