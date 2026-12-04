/** An OpenAI-shaped tool (function) definition, as sent by the client and forwarded to providers. */
export interface ToolDefinition {
  type: 'function';
  function: {
    name: string;
    description?: string;
    /** JSON Schema object for the function's parameters. */
    parameters?: Record<string, unknown>;
  };
}

/** OpenAI `tool_choice`: a mode string or a forced single function. */
export type ToolChoice =
  | 'auto'
  | 'none'
  | 'required'
  | { type: 'function'; function: { name: string } };

/** Structured-output response format request (OpenAI shape). */
export type ResponseFormat =
  | { type: 'text' }
  | { type: 'json_object' }
  | {
      type: 'json_schema';
      json_schema: {
        name: string;
        schema?: Record<string, unknown>;
        strict?: boolean;
      };
    };

/** A single tool call emitted by the model (OpenAI shape). `arguments` is a JSON string. */
export interface ToolCall {
  id: string;
  type: 'function';
  function: { name: string; arguments: string };
  /** Position among parallel tool calls; populated on streaming deltas to correlate fragments of the same call across chunks, typically absent/unused on complete non-streaming tool calls. */
  index?: number;
  /**
   * Provider data the call must carry back on the next turn. Today only Gemini's
   * `{ google: { thought_signature } }`: a Gemini 3 model answers a follow-up turn whose
   * function call lost its signature with a 400. Same field and shape as Gemini's own
   * OpenAI-compatible endpoint uses.
   */
  extra_content?: Record<string, unknown>;
}

/**
 * Anthropic's prompt-cache breakpoint. Marks the end of a prefix the provider should cache.
 * `ephemeral` is the only type Anthropic defines; the default lifetime is five minutes.
 */
export interface CacheControl {
  type: 'ephemeral';
}

/** A text part of an array-form message `content` (OpenAI shape). */
export interface TextContentPart {
  type: 'text';
  text: string;
}

/**
 * An image part of an array-form message `content` (OpenAI shape). `url` is either a remote
 * http(s) URL or a `data:image/<type>;base64,…` URL; `detail` is an OpenAI-only hint.
 */
export interface ImageContentPart {
  type: 'image_url';
  image_url: { url: string; detail?: 'auto' | 'low' | 'high' };
}

/** One part of an array-form message `content`. */
export type ContentPart = TextContentPart | ImageContentPart;

/** A single chat message in the canonical (OpenAI) shape. */
export interface ChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  /**
   * Null for an assistant message that only carries tool_calls, or a tool result's raw string.
   * An array of parts carries text and images (issue #567); only `user` messages may hold an image.
   */
  content: string | ContentPart[] | null;
  /**
   * Asks the provider to cache the prompt up to and including this message (issue #552).
   * Only Anthropic models need it — OpenAI caches long prefixes on its own — so adapters turn it
   * into a `cache_control` content block for an Anthropic model and drop it for every other.
   */
  cache_control?: CacheControl;
  /** Present on assistant messages that call tools. */
  tool_calls?: ToolCall[];
  /** Present on `tool` role messages — links the result to the assistant's call. */
  tool_call_id?: string;
}

/** A model's reply: a {@link ChatMessage} whose `content` is plain text, since no provider answers with images. */
export type AssistantMessage = Omit<ChatMessage, 'content'> & { content: string | null };

/** Canonical chat-completion request. Identical to the OpenAI Chat Completions body we accept. */
export interface NormalizedRequest {
  model: string;
  messages: ChatMessage[];
  temperature?: number;
  max_tokens?: number;
  top_p?: number;
  stop?: string | string[];
  /** Handled in G7; false/absent in G2. */
  stream?: boolean;
  /** OpenAI-shaped tool definitions available to the model. */
  tools?: ToolDefinition[];
  /** How the model should use tools. */
  tool_choice?: ToolChoice;
  /** Structured-output request. OpenAI/Gemini translate natively; Anthropic is translated into a
   * forced tool call (see anthropic.adapter.ts). Never combined with `tools`/`tool_choice` by the
   * time a `NormalizedRequest` reaches an adapter: the gateway's Zod layer rejects the combination
   * when it appears directly on the raw request body, and `GatewayService.assertResponseFormatToolsCompatible`
   * re-checks after prompt-auto-attached tools and `tool_refs`-resolved tools have been merged onto
   * `tools` (both happen after Zod validation, so Zod alone cannot see them) — see
   * `gateway.service.ts`.
   *
   * Caveat: for an `openai_compatible` connection, `response_format` passes through unmodified to
   * whatever upstream/model is configured — the gateway cannot guarantee the upstream honors it, so
   * a caller may see it silently ignored (see the Supervisor Multi-Agent tutorial for a worked
   * example against OpenRouter). */
  response_format?: ResponseFormat;
  /**
   * How hard a reasoning model should think (`none`, `minimal`, `low`, `medium`, `high`,
   * `xhigh`, or whatever the upstream accepts). Forwarded as-is by the OpenAI-shaped
   * adapters; the Anthropic and Gemini adapters do not send it, and the gateway says so in
   * `x-gateway-params-ignored` (see `unappliedParams`).
   */
  reasoning_effort?: string;
}

/** Token accounting reported by the provider, in OpenAI field names. */
export interface Usage {
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number;
  /**
   * Prompt tokens the provider served from its own prefix cache, billed at a discount.
   *
   * This is a **subset of `prompt_tokens`, not an addition to it** — OpenAI reports it as
   * `usage.prompt_tokens_details.cached_tokens`, and `prompt_tokens` already includes it.
   * Cost therefore charges `prompt_tokens - cached_tokens` at the full input rate and
   * `cached_tokens` at the discounted one (see `CACHED_INPUT_DISCOUNT` in `models.ts`).
   *
   * Absent when the provider does not report a cached count. OpenAI reports it on its own;
   * Anthropic (native `cache_read_input_tokens`, or OpenRouter's `cached_tokens`) only when the
   * request carried a `cache_control` marker.
   */
  cached_tokens?: number;
  /**
   * Prompt tokens written into the provider's cache on this call — also a **subset of
   * `prompt_tokens`**. Anthropic bills a cache write above the normal input rate (1.25x), so a
   * write is not free; see `cacheRatesFor` in `models.ts`. Absent when nothing was written.
   */
  cache_write_tokens?: number;
  /**
   * Completion tokens the model spent reasoning — a **subset of `completion_tokens`**, already
   * billed at the output rate. OpenAI and OpenAI-compatible providers send it as
   * `usage.completion_tokens_details.reasoning_tokens`; Gemini as `thoughtsTokenCount`.
   * Absent when the provider reports none.
   */
  reasoning_tokens?: number;
}

/**
 * Canonical chat-completion response (OpenAI shape).
 * `object` and `created` are optional passthroughs kept for byte-compatibility with
 * strict OpenAI clients (see contract note in the plan); consumers only rely on
 * `id`, `model`, `choices`, and `usage`.
 */
export interface NormalizedResponse {
  id: string;
  model: string;
  object?: string;
  created?: number;
  choices: { index: number; message: AssistantMessage; finish_reason: string | null }[];
  usage: Usage;
}

/** Decrypted credentials handed to an adapter. `baseUrl` overrides the provider default. */
export interface ProviderCredentials {
  apiKey: string;
  baseUrl?: string;
  /**
   * Extra headers from the connection's `config.headers`, sent on every call. Only the
   * OpenAI-compatible adapter reads them (issue #790); the names that carry auth or that
   * the adapter sets itself were refused when the connection was saved.
   */
  headers?: Record<string, string>;
  /**
   * Top-level fields added to every request body: chat, streamed chat and embeddings. Only the
   * OpenAI-wire adapter sends them. They are written last, so they win over any field of the same
   * name the request carries: every call on the platform key must send
   * `provider: { data_collection: 'deny' }`. Set for the free plan's managed connection only,
   * never from a request.
   */
  bodyFields?: Readonly<Record<string, unknown>>;
}

/** A single streamed delta. Declared here; consumed by the G7 streaming step. */
export interface StreamChunk {
  delta: string;
  finish_reason: string | null;
  usage?: Usage;
  /** Incremental tool-call deltas (OpenAI streaming shape), when the model is calling tools. */
  tool_calls?: ToolCall[];
}

/** A batch embeddings request in the gateway's canonical shape. */
export interface EmbedRequest {
  /** The provider's own (upstream) model name. */
  model: string;
  /** Texts to embed, in order. One call takes at most the batch the caller chose. */
  input: string[];
}

/** The vectors for an {@link EmbedRequest}, in input order. */
export interface EmbedResponse {
  /** One vector per input, `vectors[i]` for `input[i]`. */
  vectors: number[][];
  /**
   * Tokens the provider billed. When it reports none (Gemini always; some OpenAI-compatible
   * hosts) the count is estimated from the texts and `estimated` is true, so the usage row
   * can say so.
   */
  usage: { promptTokens: number; estimated?: boolean };
}
