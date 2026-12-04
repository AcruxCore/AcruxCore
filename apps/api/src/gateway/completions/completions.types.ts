import { z } from 'zod';
import type { ChatMessage, NormalizedRequest, NormalizedResponse } from '../providers/types';
import { CacheControlSchema } from '../../prompts/versions/versions.types';
import { parseDataImageUrl } from '../providers/message-content';

/** OpenAI tool (function) definition. `parameters` is an arbitrary JSON Schema object. */
export const ToolDefinitionSchema = z.object({
  type: z.literal('function'),
  function: z.object({
    name: z.string().min(1),
    description: z.string().optional(),
    parameters: z.record(z.unknown()).optional(),
  }),
});

/** OpenAI tool_choice. */
export const ToolChoiceSchema = z.union([
  z.enum(['auto', 'none', 'required']),
  z.object({ type: z.literal('function'), function: z.object({ name: z.string().min(1) }) }),
]);

/** A model-emitted tool call (arguments is a JSON string). */
export const ToolCallSchema = z.object({
  id: z.string().min(1),
  type: z.literal('function'),
  function: z.object({ name: z.string().min(1), arguments: z.string() }),
  // Gemini's thought signature, sent back the way the gateway handed it out. Without
  // it here, Zod stripped the field and a Gemini 3 tool loop failed on its second turn.
  extra_content: z.record(z.unknown()).optional(),
});

/**
 * Catalog reference: resolve a stored tool version to an OpenAI tool definition.
 *
 * Either follow an `alias` (defaulting to `production`) or pin one exact `version` —
 * never both, since a ref carrying both names two different builds.
 */
export const ToolRefSchema = z
  .object({
    name: z.string().min(1),
    alias: z.string().optional(),
    version: z.number().int().positive().optional(),
  })
  .refine((r) => !(r.alias !== undefined && r.version !== undefined), {
    message: 'a tool_ref takes either alias or version, not both.',
  });

/** Longest remote image URL accepted; a `data:` URL is bounded by the request body limit instead. */
const MAX_REMOTE_IMAGE_URL_LENGTH = 2048;

/**
 * An image URL: a `data:image/...;base64,` URL or a remote http(s) URL. Anything else
 * (`file:`, `ftp:`, `data:text/html`) is refused here so it never reaches a provider.
 */
export const ImageUrlSchema = z.string().refine(
  (u) =>
    parseDataImageUrl(u) !== null ||
    (u.length <= MAX_REMOTE_IMAGE_URL_LENGTH && /^https?:\/\//i.test(u)),
  { message: 'image_url.url must be an http(s) URL or a data:image/...;base64 URL' },
);

/**
 * An image URL in a request body: a valid image URL, or a template such as `{{ receipt_url }}`
 * that `variables` fills in. A template is checked as an image URL after it is rendered, before
 * any provider call, so a bad rendered value is still refused.
 */
const RequestImageUrlSchema = z.union([
  ImageUrlSchema,
  z.string().refine((u) => /\{\{|\{%/.test(u), { message: 'image_url.url must be an http(s) URL or a data:image/...;base64 URL' }),
]);

/** One part of an array-form `content`: text or an image (OpenAI shape). */
export const ContentPartSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('text'), text: z.string() }),
  z.object({
    type: z.literal('image_url'),
    image_url: z.object({ url: RequestImageUrlSchema, detail: z.enum(['auto', 'low', 'high']).optional() }),
  }),
]);

/** A single chat message (canonical OpenAI shape), including tool calls and tool results. */
export const ChatMessageSchema = z
  .object({
    role: z.enum(['system', 'user', 'assistant', 'tool'], {
      errorMap: () => ({ message: "role must be 'system', 'user', 'assistant', or 'tool'" }),
    }),
    // `.default(null)` (not the brief's bare `.optional()`) so a caller may still
    // OMIT `content` — valid OpenAI shape for an assistant message that only carries
    // `tool_calls` — while the inferred DTO type collapses to `string | null` (no
    // `undefined`), matching `ChatMessage.content` exactly. superRefine below still
    // rejects a missing/null content where the role requires a real string.
    content: z.union([z.string(), z.array(ContentPartSchema).min(1, 'content parts must not be empty')]).nullable().default(null),
    tool_calls: z.array(ToolCallSchema).optional(),
    tool_call_id: z.string().optional(),
    /** Anthropic prompt-cache marker; see `ChatMessage.cache_control`. */
    cache_control: CacheControlSchema.optional(),
  })
  .superRefine((m, ctx) => {
    if (m.role === 'tool' && (m.tool_call_id === undefined || m.tool_call_id.length === 0)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'A tool message requires tool_call_id.' });
    }
    if (m.role === 'tool' && typeof m.content !== 'string') {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'A tool message requires string content.' });
    }
    if (m.role !== 'user' && Array.isArray(m.content) && m.content.some((p) => p.type === 'image_url')) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: `An image can only be sent in a user message, not in a ${m.role} message.` });
    }
    // system/user must have non-empty content; assistant may have null content when tool_calls present.
    if ((m.role === 'system' || m.role === 'user') && (m.content === undefined || m.content === null || m.content.length === 0)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'content must not be empty' });
    }
    if (m.role === 'assistant' && (m.content === undefined || m.content === null) && (m.tool_calls === undefined || m.tool_calls.length === 0)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'assistant message needs content or tool_calls' });
    }
  });

/**
 * A prompt reference (G8) — resolve a stored prompt by name + alias and render it
 * with Phase 1's engine to produce the `messages`. Supplied instead of `messages`.
 */
export const PromptRefSchema = z.object({
  name: z.string().min(1, 'prompt.name is required'),
  alias: z.string().min(1, 'prompt.alias is required'),
  variables: z.record(z.unknown()).default({}),
  /**
   * Render this version's template instead of the alias's; the alias still decides
   * the tools (phase-5 FAQ Q58). How a test run pins a candidate before promoting it.
   */
  version: z.number().int().positive('prompt.version must be a positive integer').optional(),
});

/** Validated prompt reference (G8). */
export type PromptRef = z.infer<typeof PromptRefSchema>;

/**
 * Optional per-request gateway control knobs (G5). Stripped from the body before it
 * reaches the provider adapter so the outgoing request stays OpenAI-compatible.
 */
export const GatewayControlSchema = z
  .object({
    /** Max retries on the SAME connection for a transient error (default 1, capped at 5). */
    maxRetries: z.number().int().min(0).max(5).optional(),
    /**
     * Whether a failed deployment may hand off to the next model in the chain
     * (default true). `false` confines the call to the requested model, so a
     * failure comes back as an error instead of a different model's answer.
     * Honoured on both the streaming and non-streaming paths; it does not
     * disable same-deployment retries, which are the same model.
     */
    fallback: z.boolean().optional(),
  })
  .strict();

/** Validated gateway control object (G5). */
export type GatewayControl = z.infer<typeof GatewayControlSchema>;

/** Structured-output response format schema (OpenAI shape). */
export const ResponseFormatSchema = z.union([
  z.object({ type: z.literal('text') }),
  z.object({ type: z.literal('json_object') }),
  z.object({
    type: z.literal('json_schema'),
    json_schema: z.object({
      name: z.string(),
      schema: z.record(z.unknown()).optional(),
      strict: z.boolean().optional(),
    }),
  }),
]);

/**
 * The optional `trace` object a caller may send alongside the completion.
 *
 * Every field is optional and each is validated on its own, because the object is
 * decoration on a paid call: one mistyped field must not cost the caller the
 * other five, and it must never fail the completion itself. `readContextObject`
 * in the controller keeps what parses and names what does not.
 *
 * This object used to be read off the raw body with a bare cast. A `tags` that
 * was a string rather than an array reached Prisma as a string and threw inside
 * the trace write, which is best-effort — so the call was answered and billed
 * with its trace silently missing (issue #511).
 */
export const TraceContextBodySchema = z
  .object({
    traceId: z.string().uuid(),
    parentSpanId: z.string().min(1),
    sessionId: z.string().min(1),
    capturePayloads: z.boolean(),
    name: z.string(),
    /** A name used only if the trace has no real one yet — see FAQ Q33. */
    nameIfUnset: z.string(),
    tags: z.array(z.string()),
    metadata: z.record(z.unknown()),
  })
  .partial();

/** The validated `trace` object. */
export type TraceContextBody = z.infer<typeof TraceContextBodySchema>;

/**
 * The optional `span` object (T9) — the same name/tags/metadata fields as
 * {@link TraceContextBodySchema}, applied to this call's own span.
 */
export const SpanContextBodySchema = z
  .object({
    name: z.string(),
    tags: z.array(z.string()),
    metadata: z.record(z.unknown()),
  })
  .partial();

/** The validated `span` object. */
export type SpanContextBody = z.infer<typeof SpanContextBodySchema>;

/** The chat-completions body fields, before the cross-field checks and the alias fold. */
const ChatCompletionRequestObjectSchema = z
  .object({
    model: z.string().min(1).optional(),
    messages: z.array(ChatMessageSchema).min(1, 'messages must be a non-empty array').optional(),
    /** G8: resolve a stored prompt instead of sending raw messages. */
    prompt: PromptRefSchema.optional(),
    /**
     * Lineage for a caller that rendered the prompt itself and is sending the rendered
     * `messages`: which prompt version they came from. Stamped on the request row and the
     * `llm` span, so a client-side tool loop is as traceable back to its prompt as a
     * server-rendered `prompt` reference is.
     *
     * Ignored (not rejected) alongside `prompt`, which renders server-side and therefore
     * knows the exact version it used. Must belong to the calling team — another team's id
     * is a 400, never a stamp.
     *
     * Send the values you rendered with as top-level `variables` too. They are stored on
     * the span as replay lineage — not re-rendered — and without them the run can never
     * become an evaluation dataset example (#412).
     */
    prompt_version_id: z.string().uuid('prompt_version_id must be a UUID').optional(),
    temperature: z.number().min(0).max(2).optional(),
    max_tokens: z.number().int().positive().optional(),
    /**
     * OpenAI's current name for `max_tokens`, and the one OpenAI's docs use. Folded into
     * `max_tokens` after validation, so the adapters, the cache key and the budget estimate
     * only ever read one field. Each adapter then picks the wire name its provider wants.
     * It used to be stripped by Zod, so the call ran with no output limit (issue #806).
     * `null` means "not set", as in OpenAI's own schema, so it is read as absent.
     */
    max_completion_tokens: z
      .number()
      .int()
      .positive()
      .nullish()
      .transform((v) => v ?? undefined),
    top_p: z.number().min(0).max(1).optional(),
    stop: z.union([z.string(), z.array(z.string())]).optional(),
    stream: z.boolean().optional(),
    /** G5: optional routing/retry control; stripped before the adapter call. */
    gateway: GatewayControlSchema.optional(),
    /**
     * B1: values for `{{ placeholders }}` in ad-hoc `messages`; rendered server-side.
     *
     * Always recorded on the `llm` span's payload, whether or not they were rendered
     * here. Alongside `prompt_version_id` they are lineage only — the caller has
     * already rendered, so re-rendering could mangle model output that happens to
     * contain `{{`, but the values are still what an evaluation replays (#412).
     */
    variables: z.record(z.unknown()).optional(),
    /** Q5: inline OpenAI-shaped tool definitions. */
    tools: z.array(ToolDefinitionSchema).optional(),
    /** Q5: tool usage control. */
    tool_choice: ToolChoiceSchema.optional(),
    /** Q5: resolve stored tool versions from the catalog and merge into `tools`. */
    tool_refs: z.array(ToolRefSchema).optional(),
    /** Structured-output response format. */
    response_format: ResponseFormatSchema.optional(),
    /**
     * Reasoning effort for a reasoning model (OpenAI o-series / gpt-5, z.ai GLM, DeepSeek).
     * Forwarded as-is, not checked against a list: each provider names its own levels, and
     * an upstream that rejects a value says so in its own error. This field used to be
     * stripped by Zod, so the model thought at its default effort, silently (issue #593).
     * `null` means "not set", as in OpenAI's own schema, so it is read as absent.
     */
    reasoning_effort: z
      .string()
      .min(1)
      .max(32)
      .nullish()
      .transform((v) => v ?? undefined),
    /**
     * OpenAI's streaming options. `include_usage: true` asks for one last chunk with empty
     * `choices` and the call's `usage`. The gateway always asks its upstream for usage, so
     * this only decides whether the caller is sent it.
     */
    stream_options: z.object({ include_usage: z.boolean().optional() }).optional(),
  });

/**
 * Every top-level field name the request schema reads, `max_completion_tokens` included.
 * The controller lists any other body field in `x-gateway-params-ignored`.
 */
export const CHAT_COMPLETION_REQUEST_FIELDS: readonly string[] = Object.keys(ChatCompletionRequestObjectSchema.shape);

/**
 * Validated body for POST /gateway/chat/completions (OpenAI-compatible).
 *
 * A caller supplies EITHER raw `messages` OR a `prompt` reference (G8) — exactly
 * one. Supplying both or neither is a validation error (superRefine). When
 * `prompt` is present the pipeline fills `messages` from Phase 1's render engine.
 *
 * `max_completion_tokens` is an alias of `max_tokens` and is folded into it, so the
 * parsed output never carries it. Both with different values is a validation error.
 */
export const ChatCompletionRequestSchema = ChatCompletionRequestObjectSchema
  .superRefine((data, ctx) => {
    if (
      data.max_tokens !== undefined &&
      data.max_completion_tokens !== undefined &&
      data.max_tokens !== data.max_completion_tokens
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'max_tokens and max_completion_tokens are the same limit; send one, or the same value in both.',
        path: ['max_completion_tokens'],
      });
    }
    const hasMessages = data.messages !== undefined;
    const hasPrompt = data.prompt !== undefined;
    if (hasMessages === hasPrompt) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Provide exactly one of `messages` or `prompt`.',
      });
    }
    // B1: top-level `variables` only applies to ad-hoc `messages`. A `prompt` ref
    // has its own `variables` and is rendered by the prompt path — combining them
    // would double-render, so reject it.
    if (data.prompt !== undefined && data.variables !== undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Put variables inside `prompt.variables`; top-level `variables` is only for raw `messages`.',
      });
    }
    // Fast path for the common case: inline `tools`/`tool_choice`/`tool_refs`
    // alongside `response_format` on the same raw body. This is cheaper than
    // waiting for the service layer, but it is NOT the full guarantee — a
    // stored prompt's auto-attached tools, or a `tool_refs` lookup's resolved
    // tools, don't exist yet at this point (they're populated by
    // `GatewayService.mergeAutoAttachedTools`/`resolveAndMergeTools` after this
    // schema runs). The authoritative check is `GatewayService`'s
    // `assertResponseFormatToolsCompatible`, which re-checks post-merge.
    if (
      data.response_format !== undefined &&
      (data.tools !== undefined || data.tool_choice !== undefined || data.tool_refs !== undefined)
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'response_format cannot be combined with tools, tool_choice, or tool_refs on the same request',
        path: ['response_format'],
      });
    }
  })
  .transform(({ max_completion_tokens, ...rest }) => ({
    ...rest,
    max_tokens: rest.max_tokens ?? max_completion_tokens,
  }));

/** Typed request DTO; structurally a NormalizedRequest plus the optional gateway control. */
export type ChatCompletionRequestDto = z.infer<typeof ChatCompletionRequestSchema>;

/**
 * Request type the pipeline accepts (G5): the canonical adapter-facing
 * {@link NormalizedRequest} plus the optional `gateway` control field.
 * `GatewayService.complete` destructures `gateway` off before building the
 * `NormalizedRequest` handed to the adapter.
 */
export type GatewayCompletionRequest = Omit<NormalizedRequest, 'messages' | 'model'> & {
  /** Optional at the pipeline boundary: filled from a version's bound model (#12)
   * when absent, or rejected (400) if still empty after resolution. */
  model?: string;
  /** Optional at the pipeline boundary: filled from `prompt` (G8) when absent. */
  messages?: ChatMessage[];
  /** G8 prompt reference; the pipeline renders it into `messages` and strips it. */
  prompt?: PromptRef;
  /** Client-supplied lineage for pre-rendered `messages`; verified, then stripped. */
  prompt_version_id?: string;
  /** B1: values for `{{ }}` in ad-hoc `messages`; rendered then stripped. */
  variables?: Record<string, unknown>;
  gateway?: GatewayControl;
  /** Q5: catalog references, resolved+merged into `tools` in the service (Task 5). */
  tool_refs?: { name: string; alias?: string; version?: number }[];
  /** Whether a stream ends with a usage chunk; read by the controller, then stripped. */
  stream_options?: { include_usage?: boolean };
};

/**
 * Auth/scope/limit context threaded into the pipeline. In G2 it is built from the
 * session / personal API key (teamId + actorId only). G3 populates the rest from a
 * virtual key.
 */
export interface GatewayCallContext {
  teamId: string;
  virtualKeyId?: string;
  actorId?: string;
  allowedModels?: string[] | null;
  allowedProviders?: string[] | null;
  maxRpm?: number | null;
  maxTpm?: number | null;
  cacheTtlSeconds?: number | null;
  /** T1 trace context: an existing trace to nest this call's span under. */
  traceId?: string;
  /** T1 trace context: the parent span's opaque ref (OTel span id). */
  parentSpanRef?: string;
  /** T1 trace context: session id, used only when minting a new trace. */
  sessionId?: string;
  /** T1 trace context: per-request payload-capture override (FAQ Q5). */
  capturePayloads?: boolean;
  /**
   * T8 trace context: caller-supplied trace name; absent → timestamp fallback (FAQ
   * Q12). On an existing trace, supplying this overwrites the current name
   * (last-explicit-write-wins, T9, FAQ Q11 revised); omitting it never resets one.
   *
   * This is the *instruction* channel — use it for a name the caller actually chose.
   * For a name a client library merely defaults to, use {@link traceNameIfUnset}.
   */
  traceName?: string;
  /**
   * T8 trace context: a name to use only if the trace does not have a real one yet
   * (FAQ Q33). Fills in the Q12 timestamp fallback and is otherwise ignored, so a call
   * that merely *joins* a trace cannot rename it.
   *
   * Exists because `traceName` cannot express the difference between "call this run X"
   * and "call it X if nothing better is known". A client with only the latter to say had
   * to either send an instruction it did not mean — which is how a tool loop renamed
   * other calls' traces to `runToolLoop` (issue #358) — or send nothing and lose the
   * name on the traces it really did open. `traceName` wins when both are present.
   */
  traceNameIfUnset?: string;
  /** T8 trace context: tags to set (new trace) or merge into (existing trace, FAQ Q11). */
  traceTags?: string[];
  /** T8 trace context: JSON metadata to set (new trace) or merge into (existing trace, FAQ Q11). */
  traceMetadata?: Record<string, unknown>;
  /** T9: caller-supplied name for THIS call's span; absent → timestamp fallback (FAQ Q15). */
  spanName?: string;
  /** T9: caller-supplied tags for THIS call's span (no merge — always a new span row, FAQ Q13). */
  spanTags?: string[];
  /** T9: caller-supplied JSON metadata for THIS call's span (FAQ Q13). */
  spanMetadata?: Record<string, unknown>;
  /** Set by an internal caller (e.g. the online-eval judge) to attribute this call's spend if it crosses a budget threshold. Never set by an external API caller. */
  contributingSource?: string;
  /**
   * Set by an internal caller (an eval cell or judge call on a shared worker slot) to end
   * the whole call, retries and fallbacks included, sooner than the gateway's own chain
   * deadline. Absent: the gateway's deadline applies. Never set by an external API caller.
   */
  chainDeadlineMs?: number;
  /**
   * Who started this call, when it may use the free plan's managed models: a signed-in,
   * verified dashboard user (`dashboard`), the website widget (`widget`) or knowledge-base
   * indexing (`indexing`). Absent: a managed primary is refused with 403
   * `FREE_MODEL_NOT_ALLOWED` and managed fallbacks are skipped (spec section 2).
   *
   * `agent-run` is narrower: the knowledge search of any agent run, whoever started it (an API
   * key, the SDK, an evaluation). It admits the managed **embedding** model only, so an agent
   * moved to the team's own chat model keeps its base; a managed chat model is still refused
   * (phase-6 FAQ Q22).
   *
   * Set only by in-process callers; never from a request body or header.
   */
  freeModelOrigin?: 'dashboard' | 'widget' | 'indexing' | 'agent-run';
  /**
   * True when a signed-in dashboard user whose email is not verified started this call. It grants
   * nothing: it only changes the `FREE_MODEL_NOT_ALLOWED` message to ask for the verification
   * that would let the call through. Set only by in-process callers, like `freeModelOrigin`.
   */
  unverifiedEmail?: true;
}

/** Result of a completed gateway call: the OpenAI body plus metadata for headers/logging. */
export interface GatewayResult {
  body: NormalizedResponse;
  provider: string;
  model: string;
  costUsd: number | null;
  cacheHit: boolean;
  requestId: string;
  /** RPM headroom after this call; undefined when no RPM limit applies. Surfaced as x-gateway-ratelimit-remaining. (G4) */
  rateLimitRemaining?: number;
  /**
   * Fields the serving deployment refused with a 400, so it was called again without them
   * (see `withoutRefusedReasoningEffort`). Listed in `x-gateway-params-ignored`. Absent on
   * a cache hit and when nothing was dropped.
   */
  droppedParams?: string[];
  /**
   * The trace this call's `llm` span landed in — either the caller-supplied
   * `x-trace-id` or the one the gateway minted. Surfaced as `x-gateway-trace-id`
   * so a client-side tool loop can thread all its spans into one trace. Undefined
   * when the best-effort span write produced nothing.
   */
  traceId?: string;
  /**
   * The opaque ref of the `llm` span this call recorded. Surfaced as
   * `x-gateway-span-id` so a caller can nest child (e.g. `tool`) spans under it.
   */
  spanRef?: string;
}

/**
 * Input for GatewayRepository.recordRequest — one gateway_requests row. `promptVersionId`
 * is populated by G8 lineage and `meta` by G5 routing; both are absent/null in G2.
 */
export interface RecordRequestInput {
  /**
   * Optional pre-generated row id. Streaming (G7) supplies this so the id flushed
   * in the `x-gateway-request-id` header (before the row is written at stream end)
   * matches the persisted row. Omitted for non-streaming — the DB default generates it.
   */
  id?: string;
  teamId: string;
  virtualKeyId?: string | null;
  providerConnectionId?: string | null;
  /** The registered model (deployment) that served this request; null when unresolved. */
  gatewayModelId?: string | null;
  provider?: string | null;
  requestedModel: string;
  resolvedModel?: string | null;
  status: 'success' | 'error' | 'cache_hit';
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  costUsd?: number | null;
  latencyMs?: number | null;
  cacheHit: boolean;
  /** Populated by G8 lineage; null in G2. */
  promptVersionId?: string | null;
  /** Populated by G5 routing (needs the `meta` JSONB column added in G5); absent in G2. */
  meta?: Record<string, unknown> | null;
  errorCode?: string | null;
}
