// Type-only import: erased at compile time, so this does not create a runtime cycle
// with tools.ts (which imports acruxcoreError, whose only import from here is a type).
import type { AcruxTool, ZodLikeSchema } from './tools';

/**
 * Anthropic's prompt-cache marker. On a message, it asks an Anthropic model to cache the prompt up
 * to and including that message; the gateway drops it for every other model.
 */
export interface CacheControl {
  type: 'ephemeral';
}

/** A text part of a message's `content` list. */
export interface TextPart {
  type: 'text';
  text: string;
}

/**
 * An image part of a message's `content` list. `url` is an http(s) link the model's provider
 * downloads, or a `data:image/<type>;base64,…` URL that carries the bytes. `detail` is an OpenAI-only hint.
 * In a stored prompt, `url` can be a template such as `{{ receipt_url }}`.
 */
export interface ImagePart {
  type: 'image_url';
  image_url: { url: string; detail?: 'auto' | 'low' | 'high' };
}

/** One part of a message's `content` list: text or an image. */
export type ContentPart = TextPart | ImagePart;

/**
 * A single chat message. Content is null for an assistant turn that only calls tools. A `user`
 * message can instead hold a list of text and image parts, to send an image to a vision model.
 */
export interface Message {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string | ContentPart[] | null;
  /** Cache the prompt up to and including this message, on Anthropic models. */
  cache_control?: CacheControl;
  /** Present on assistant turns that call tools. */
  tool_calls?: ToolCall[];
  /** Present on `tool` messages — links a result to the assistant's call. */
  tool_call_id?: string;
}

/** A message the model returned: its `content` is text, or null when it only calls tools. */
export type AssistantMessage = Message & { content: string | null };

/** A tool call emitted by the model. `arguments` is a JSON string. */
export interface ToolCall {
  id: string;
  type: 'function';
  function: { name: string; arguments: string };
  /**
   * Provider data that must go back with the call on the next turn. Today that is only
   * Gemini's `{ google: { thought_signature } }`: a Gemini 3 model refuses a follow-up
   * turn whose function call has lost it. Keep the tool call as you received it and the
   * SDK and the gateway send it back for you.
   */
  extra_content?: Record<string, unknown>;
}

/** An OpenAI-shaped tool (function) definition. */
export interface ToolDefinition {
  type: 'function';
  function: { name: string; description?: string; parameters?: Record<string, unknown> };
}

/** How the model should use tools. */
export type ToolChoice = 'auto' | 'none' | 'required' | { type: 'function'; function: { name: string } };

/**
 * Structured-output response format (OpenAI-shaped `response_format`), passed straight
 * through to the gateway. `'json_schema'` asks the model for a specific typed shape —
 * the gateway translates the format to each provider's native structured-output mode
 * (OpenAI/Gemini natively; Anthropic via a forced tool call under the hood, invisible to
 * the caller) and relies on the *provider* to honor it. The gateway does NOT validate the
 * model's returned content against `json_schema.schema` itself, so if schema conformance
 * is load-bearing, parse and validate the returned content on your side.
 *
 * Mutually exclusive with `tools`/`toolChoice`/`toolRefs` on the same gateway request —
 * the gateway rejects a request carrying both with a 400 `VALIDATION_ERROR`, whether the
 * tools are inline, resolved from `toolRefs`, or auto-attached from a stored prompt
 * version (the gateway re-checks after resolving all three, so there's no combination
 * that slips through). Pass both to {@link acruxcore.runToolLoop} and the SDK handles it
 * for you: it gathers with `tools` and no `responseFormat`, then makes one follow-up call
 * with `responseFormat` and no tools to shape the final typed answer, both on one trace.
 * Only `chat()` callers — who manage their own messages — must keep the two apart manually.
 */
export type ResponseFormat =
  | { type: 'text' }
  | { type: 'json_object' }
  | { type: 'json_schema'; json_schema: { name: string; schema?: Record<string, unknown>; strict?: boolean } }
  | { zod: ZodLikeSchema<unknown>; name: string; strict?: boolean };

/**
 * Per-tool resolution metadata returned alongside `RenderResult.tools` — parallel to
 * it, never merged into it, since a `tools` entry is sometimes forwarded as-is into a
 * provider's `tools` array and must stay exactly OpenAI-shaped. Reports which tool
 * alias (or pin) each binding actually resolved through, and which binding decided
 * it. See {@link withToolOverride}.
 */
export interface ToolResolution {
  /** The tool's catalog name — matches `function.name` on the paired `tools` entry. */
  name: string;
  /** The tool alias actually followed, or absent when the binding is pinned. */
  alias?: string;
  /** The pinned version number, or absent when the binding follows an alias. */
  pinnedVersionNumber?: number;
  /** The tool version number this render actually resolved to, either way. */
  versionNumber: number;
  /**
   * Which binding decided this entry: `'alias'` when the prompt alias being rendered
   * has a binding of its own for this tool, `'default'` when it inherited the
   * prompt's default binding.
   */
  source: 'alias' | 'default';
}

/** Result of renderPrompt: templated messages plus the tools bound to this prompt alias. */
export interface RenderResult {
  messages: Message[];
  tools: ToolDefinition[];
  /** Per-tool resolution metadata, parallel to `tools` — see {@link ToolResolution}. */
  toolResolutions: ToolResolution[];
  /**
   * The prompt version's bound default model (or null when none is set). Pass it
   * straight to {@link acruxcore.chat} / {@link acruxcore.runToolLoop} to run the
   * prompt on its bound model instead of hardcoding one.
   */
  model: string | null;
  /**
   * The resolved prompt version's id, or null if the server response omitted it
   * (defensive default; the render endpoint always includes it). Pass to
   * {@link acruxcore.chat} / {@link acruxcore.runToolLoop} as `promptVersionId` so a
   * client-reported trace (BYO or gateway) carries prompt lineage.
   */
  versionId: string | null;
  /** The resolved prompt version's number (matches versionId 1:1), or null. */
  versionNumber: number | null;
  /**
   * The variables this render was performed with — exactly what was passed to
   * `prompts.render()`, echoed back so a caller holding only the result still has them.
   *
   * `runPromptWithTools` forwards these for you. Pass them yourself as `variables` on
   * {@link acruxcore.chat} / {@link acruxcore.runToolLoop} whenever you hand the rendered
   * messages over by hand, or the run cannot become an evaluation dataset example — see
   * {@link ChatOptions.variables}.
   */
  variables: Record<string, unknown>;
}

/**
 * BYO (bring-your-own-key) provider config. Present on a chat()/runToolLoop() call
 * (or the client's default) routes that call directly to `baseUrl` instead of our
 * gateway — the gateway hop and its network latency are skipped entirely, and
 * `apiKey` is sent only to `baseUrl`, never to us.
 */
export interface ProviderConfig {
  /**
   * The provider's base URL, e.g. "https://openrouter.ai/api/v1". Optional for the
   * `'anthropic'` and `'gemini'` kinds, which default to their own hosts.
   */
  baseUrl?: string;
  /** Sent only to `baseUrl`: as `Authorization: Bearer`, or as Anthropic's `x-api-key` or
   * Gemini's `x-goog-api-key`. */
  apiKey: string;
  /**
   * What kind of server `baseUrl` is, and so which API the SDK speaks to it:
   *
   * - `'anthropic'` calls Anthropic's native Messages API (`POST {baseUrl}/messages`).
   *   `baseUrl` defaults to `https://api.anthropic.com/v1`.
   * - `'gemini'` calls Gemini's native API (`POST {baseUrl}/models/{model}:generateContent`).
   *   `baseUrl` defaults to `https://generativelanguage.googleapis.com/v1beta`.
   * - `'openai'` calls OpenAI chat completions and sends `maxTokens` as
   *   `max_completion_tokens`, which OpenAI's reasoning models require. Set it for Azure
   *   OpenAI or a proxy in front of OpenAI.
   * - `'openai_compatible'` calls OpenAI chat completions and sends `max_tokens`, the only
   *   name many compatible servers know (OpenRouter, Groq, Together, vLLM, ...).
   *
   * For the two native kinds the SDK translates the request and the reply, so `chat()`
   * and the tool loops take and return the same OpenAI-shaped messages for every
   * provider. Leave it out and the host decides: `api.anthropic.com` is `'anthropic'`,
   * Google's `generativelanguage` host is `'gemini'` (unless the path ends in `/openai`),
   * OpenAI's own hosts are `'openai'`, and every other host is `'openai_compatible'`.
   */
  kind?: ProviderKind;
}

/** What kind of server a BYO provider is. Mirrors the gateway's connection types. */
export type ProviderKind = 'openai' | 'openai_compatible' | 'anthropic' | 'gemini';

/** Who authored a tool version. Mirrors the API's `ToolVersionSource` enum. */
export type ToolVersionSource = 'code' | 'dashboard' | 'api';

/** Outcome of one `POST /tools/sync` call. */
export interface ToolSyncResult {
  /** The catalog tool, created by the call if the name was new. */
  toolId: string;
  /**
   * The id of the version the alias points at — the value a tool span records as
   * `toolVersionId`. Absent only from an API older than this field.
   */
  versionId?: string;
  /** The version the alias points at after the call. */
  versionNumber: number;
  /** `false` when the submitted spec already matched the live one. */
  committed: boolean;
  alias: string;
  /**
   * `'dashboard'` when this commit replaced a dashboard-authored version — a hand edit
   * has stopped being live. Absent otherwise.
   */
  supersededSource?: ToolVersionSource;
}

/**
 * A reference to a catalog tool by name, naming one build in one of two ways.
 *
 * Either `alias` (the alias to follow, defaulting to `production` server-side) or
 * `version` (one exact version to pin) — never both, which the API rejects with a 400
 * rather than picking one, since a ref carrying both names two different builds.
 */
export interface ToolRef {
  name: string;
  alias?: string;
  /** Pin one exact version instead of following an alias. */
  version?: number;
}

/** One resolved catalog tool, from `POST /tools/resolve`. */
export interface ResolvedTool {
  /** The tool's id — what `tools.execute` needs. */
  toolId: string;
  /**
   * The resolved version's id — the value a tool span records as `toolVersionId`.
   * Absent only from an API older than this field.
   */
  versionId?: string;
  /** The immutable version the ref's alias resolved to. */
  versionNumber: number;
  /** `'client'` (you run it) or `'http'` (the platform can). */
  executorType: 'client' | 'http';
  /** Ready to drop into an OpenAI-style `tools[].function`. */
  function: { name: string; description?: string; parameters: Record<string, unknown> };
  /**
   * The shape the tool promises to return, when its version declares one. Present so a
   * CLIENT-side tool is checked against the same contract the platform applies to an
   * `http` one — otherwise the same tool would be validated or not depending on who ran it.
   */
  resultSchema?: Record<string, unknown>;
  /** Whether a `resultSchema` mismatch is recorded as a warning or as an error. */
  resultSchemaSeverity?: 'warn' | 'error';
}

/** One classified failure or warning, as the execute response reports it. */
export interface ToolExecuteClassification {
  /** A span error type: `http_status`, `tool_declared`, `schema_mismatch`, … */
  type: string;
  message: string;
}

/**
 * Outcome of a server-side tool execution (`POST /tools/:id/execute`).
 *
 * `error` being present does NOT mean the call threw. A tool whose upstream answered 503,
 * or whose own `failureWhen` predicate fired, still returns its body here while its span
 * is already red — whether that stops the agent is the caller's decision.
 */
export interface ToolExecuteResult {
  /** The tool's (possibly response-transformed) return value. */
  result: unknown;
  /** The upstream HTTP status the executor saw. */
  status: number;
  /** Server-measured wall-clock duration. */
  latencyMs: number;
  /** The version that actually ran. */
  toolVersionId: string;
  /** Present when a detector classified this call as failed. */
  error?: ToolExecuteClassification;
  /** Present when a detector fired but did not consider the call failed. */
  warning?: ToolExecuteClassification;
}

// ── Prompts (PromptsNamespace, `hub.prompts`) ─────────────────────────────────

/**
 * A single chat message in a prompt version's template. Content is a nunjucks template string,
 * or a list of text and image parts whose text and image `url` are each a template (only a
 * `user` message may hold an image).
 */
export interface PromptMessage {
  role: 'system' | 'user' | 'assistant';
  content: string | ContentPart[];
  /** Cache the prompt up to and including this message, on Anthropic models. */
  cache_control?: CacheControl;
}

/**
 * Which tool build a binding follows: a tool alias resolved at use-time, or a hard
 * pin to one tool version. Exactly one of the two — the API rejects a body carrying
 * both, or neither.
 *
 * Accepted by {@link PromptsNamespace.setToolBinding} (the prompt's default) and by
 * {@link PromptsNamespace.setAliasToolBinding}, which also takes `{ off: true }`.
 */
export type ToolBindingInput =
  | {
      /** Tool alias to resolve when the prompt runs, e.g. `'production'`. */
      toolAlias: string;
      pinnedVersionNumber?: never;
    }
  | {
      /** Pin an exact tool version instead of following one of the tool's aliases. */
      pinnedVersionNumber: number;
      toolAlias?: never;
    };

/**
 * What one prompt alias may bind a tool to: the same two options as the default,
 * plus `{ off: true }` — "this alias deliberately has no such tool", which exists
 * only to contradict a default that does hold it.
 */
export type AliasToolBindingInput =
  | ToolBindingInput
  | {
      /** Excludes the tool for this prompt alias only, whatever the default says. */
      off: true;
      toolAlias?: never;
      pinnedVersionNumber?: never;
    };

/**
 * One prompt→tool binding as the API reports it. `toolAlias` and
 * `pinnedVersionNumber` are mutually exclusive; both `null` means `off` is `true`.
 */
export interface ToolBindingDetail {
  /** UUID of the bound catalog tool. */
  toolId: string;
  /** The tool's current catalog name, for display. */
  toolName: string;
  /** Tool alias this binding follows, or `null` when pinned or off. */
  toolAlias: string | null;
  /** Pinned tool version number, or `null` when following an alias or off. */
  pinnedVersionNumber: number | null;
  /** `true` when both of the above are `null` — the tool is deliberately excluded. */
  off: boolean;
  /**
   * The tool version this binding resolves to right now, so you can show what will
   * actually run without a second request. `null` when off, or when the followed
   * tool alias has since disappeared.
   */
  resolvedVersionNumber: number | null;
  /** Stable ordering within this alias's list. */
  position: number;
}

/** One prompt alias and the bindings it owns, if any. */
export interface AliasToolBindings {
  /** The prompt alias name, e.g. `'production'`. */
  alias: string;
  /** Prompt version this alias currently serves — the template, not the tools. */
  versionNumber: number;
  /**
   * `false` when this alias has no rows of its own and therefore simply inherits
   * {@link PromptToolBindings.default}.
   */
  customised: boolean;
  /** Only this alias's own rows — never the inherited default. */
  bindings: ToolBindingDetail[];
}

/** The full binding picture for one prompt — the default plus every alias. */
export interface PromptToolBindings {
  /** Bindings every alias inherits unless it has a row of its own. */
  default: ToolBindingDetail[];
  /** Every prompt alias that exists today, customised or not. */
  aliases: AliasToolBindings[];
}

/** Shape of a prompt returned by `create`/`get`/`update`. */
export interface PromptDetail {
  id: string;
  name: string;
  description: string | null;
  teamId: string;
  createdBy: string;
  createdAt: string;
}

/** Shape of a prompt in {@link PromptListResult} — narrower than {@link PromptDetail} (no `teamId`/`createdBy`). */
export interface PromptListItem {
  id: string;
  name: string;
  description: string | null;
  createdAt: string;
}

/** Result of {@link PromptsNamespace.list} — a page of prompts. */
export interface PromptListResult {
  data: PromptListItem[];
  total: number;
  page: number;
  limit: number;
}

/** Body for {@link PromptsNamespace.create}. */
export interface CreatePromptInput {
  /** 1-255 chars, unique per team. */
  name: string;
  /** Up to 2000 chars. */
  description?: string;
}

/** Body for {@link PromptsNamespace.update}. At least one field must be set. */
export interface UpdatePromptInput {
  name?: string;
  /** Pass `null` to clear an existing description. */
  description?: string | null;
}

/** Query params for {@link PromptsNamespace.list}. All optional. */
export interface ListPromptsOptions {
  /** Free-text match against the prompt name. */
  search?: string;
  /** 1-based. */
  page?: number;
  limit?: number;
}

/** Body for {@link PromptsNamespace.commitVersion}. */
export interface CommitVersionInput {
  /** The version's full message list — versions are immutable, so this replaces, never patches. */
  messages: PromptMessage[];
  /** Binds a default gateway model by its `publicName`; omit to leave the version unbound. */
  model?: string;
}

/** Shape of a version in {@link VersionListResult} — omits `messages`/`promptId` to keep list pages small. */
export interface VersionListItem {
  id: string;
  versionNumber: number;
  variables: string[];
  createdBy: string;
  createdAt: string;
  /** The bound default model's current `publicName`, or `null` if unbound. */
  model: string | null;
}

/** Result of {@link PromptsNamespace.listVersions} — a page of versions. */
export interface VersionListResult {
  data: VersionListItem[];
  total: number;
  page: number;
  limit: number;
}

/** Query params for {@link PromptsNamespace.listVersions}. All optional. */
export interface ListVersionsOptions {
  /** 1-based. */
  page?: number;
  limit?: number;
}

/**
 * Query params for {@link PromptsNamespace.tracesForVersion}. All optional.
 * Same shape as {@link ListVersionsOptions} but kept as its own named type since
 * the two paginate different resources (versions vs. traces).
 */
export interface PromptVersionTracesOptions {
  /** 1-based. */
  page?: number;
  limit?: number;
}

/** An alias pointing at one immutable version, from a promote or list call. */
export interface AliasDetail {
  id: string;
  alias: string;
  versionId: string;
  versionNumber: number;
  updatedAt: string;
}

/** Shape of a version from {@link PromptsNamespace.commitVersion} or {@link PromptsNamespace.getVersion}. */
export interface VersionDetail {
  id: string;
  promptId: string;
  versionNumber: number;
  /**
   * Looser than {@link CommitVersionInput.messages} (`PromptMessage[]`) on purpose:
   * `POST /prompts/import` validates a role as any non-empty string, not just
   * `'system'|'user'|'assistant'`, so an imported version's messages can legitimately
   * carry a role outside that set — matching the server's own `VersionDetail` DTO.
   */
  messages: Array<{ role: string; content: string | ContentPart[]; cache_control?: CacheControl }>;
  variables: string[];
  /** The bound default model's current `publicName`, or `null` if unbound. */
  model: string | null;
  createdBy: string;
  createdAt: string;
  /**
   * Every alias created alongside this version. Present ONLY when this is the
   * prompt's first version (both `production` and `staging` are minted and point
   * at it) — every later commit returns no `aliases` at all, since committing
   * never moves an alias by itself.
   */
  aliases?: AliasDetail[];
}

/** Result of {@link PromptsNamespace.diff} — a unified diff between two versions. */
export interface DiffResult {
  /** Unified diff string (as produced by the `diff` package's `createPatch`). */
  diff: string;
  fromVersion: number;
  toVersion: number;
}

/** The portable export format for a single prompt version (`schemaVersion` is always `1`). */
export interface ExportedPromptVersion {
  schemaVersion: 1;
  exportedAt: string;
  prompt: {
    name: string;
    description: string | null;
  };
  version: {
    versionNumber: number;
    messages: Array<{ role: string; content: string | ContentPart[]; cache_control?: CacheControl }>;
    variables: string[];
    createdAt: string;
  };
}

/**
 * Body for {@link PromptsNamespace.importPrompt} — matches the API's `ImportBodySchema`.
 * `version.messages` items are `{ role: string; content: string }`, looser than
 * {@link PromptMessage}, since the API itself only requires non-empty strings there.
 */
export interface ImportPromptInput {
  schemaVersion: 1;
  exportedAt?: string;
  prompt: {
    name: string;
    description?: string | null;
  };
  version: {
    versionNumber?: number;
    messages: Array<{ role: string; content: string | ContentPart[]; cache_control?: CacheControl }>;
    variables?: string[];
    createdAt?: string;
  };
}

/**
 * Result of {@link PromptsNamespace.importPrompt}. `prompt.name` may differ from
 * the input on a name collision — the server appends `-imported-<unix_ms>` rather
 * than rejecting the import.
 */
export interface ImportPromptResult {
  prompt: { id: string; name: string };
  version: { id: string; versionNumber: number };
}

/** Where one of a tool's aliases currently points, as reported inline on the tool's readiness. */
export interface ToolAliasTarget {
  alias: string;
  versionNumber: number;
}

/**
 * A catalog tool's mutable shell plus its readiness — the shared shape for
 * `create`/`get`/`update`/`list` items. List items carry the SAME full shape as
 * `get`/`create`/`update` — there is no narrower list-item DTO for tools.
 */
export interface ToolDetail {
  id: string;
  name: string;
  description: string | null;
  teamId: string;
  createdBy: string;
  createdAt: string;
  /** True once a version exists and `production` points at one — the resolvable state. */
  callable: boolean;
  /** How many versions have been committed. Zero means the tool is a name only. */
  versionCount: number;
  /** Highest committed version number, or null when there are none. */
  latestVersionNumber: number | null;
  /**
   * Executor of the version `production` currently serves — who runs the call. Null
   * when the tool is not callable. Production's, not the latest version's, because
   * that is what an unqualified `tool_ref` and a newly connected binding both resolve to.
   */
  executorType: 'client' | 'http' | null;
  /** Every alias on the tool with the version it points at, `production` first. */
  aliases: ToolAliasTarget[];
}

/** Result of {@link ToolsNamespace.list} — a page of tools. */
export interface ToolListResult {
  data: ToolDetail[];
  total: number;
  page: number;
  limit: number;
}

/** Input to {@link ToolsNamespace.create}. */
export interface CreateToolInput {
  /** Must match `^[a-zA-Z0-9_-]{1,64}$` — the function name the model sees. */
  name: string;
  description?: string;
}

/** Input to {@link ToolsNamespace.update}. At least one field is required by the API. */
export interface UpdateToolInput {
  name?: string;
  /** Pass `null` to clear an existing description; omit to leave it untouched. */
  description?: string | null;
}

/** Query params for {@link ToolsNamespace.list}. All optional. */
export interface ListToolsOptions {
  search?: string;
  page?: number;
  limit?: number;
}

/**
 * A tool version's executor, as a discriminated union on `type`. `'client'` means the
 * caller's own app runs the tool; `'http'` means the platform can call it directly.
 */
export type ToolExecutor =
  | { type: 'client' }
  | {
      type: 'http';
      url: string;
      method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
      headers: { name: string; value: string }[];
      query: { name: string; value: string }[];
      /**
       * @deprecated Never applied. A commit carrying a non-empty value is rejected. The
       * request body is the tool's arguments as sent; shape it with `requestTransform`.
       */
      bodyTemplate?: string;
      /**
       * @deprecated Never applied. A commit carrying a non-empty list is rejected. Bind an
       * argument by putting `{{arg.NAME}}` in a query value, a header value or the URL:
       * `query: [{ name: 'name', value: '{{arg.city}}' }]`.
       */
      argMapping?: { arg: string; in: 'query' | 'path' | 'header' | 'body'; path?: string }[];
      requestTransform?: string;
      responseTransform?: string;
      /**
       * A JS predicate deciding whether a completed call actually failed, for the case
       * only the tool's owner can judge — an HTTP 200 carrying
       * `{"error": "location not found"}`. Same contract as the two transforms: a source
       * defining `function transform(input) { ... }`, checked at commit. It receives the
       * raw `{ status, headers, body }` and returns `null` for a success or
       * `{ type?, message }` to declare a failure.
       */
      failureWhen?: string;
      /**
       * JSON Schema the transformed result must satisfy — the shape the model actually
       * consumes.
       */
      resultSchema?: Record<string, unknown>;
      /**
       * What a `resultSchema` mismatch means. Absent on the server reads as `warn`, but
       * this is deliberately left `.optional()` with no default here too: the server
       * itself never defaults it (a default would rewrite every stored executor's JSON,
       * including the overwhelming majority that declare no result schema at all), so a
       * client-side default would just be a value this field never actually carries.
       */
      resultSchemaSeverity?: 'warn' | 'error';
    };

/** Input to {@link ToolsNamespace.commitVersion}. */
export interface CommitToolVersionInput {
  description?: string;
  changelog?: string;
  /**
   * Defaults server-side to `'api'`. `'code'` is rejected here — only `tools.sync`
   * (`POST /tools/sync`) may write it, since that value means "derived from a
   * decorated function" and a hand-rolled commit must not be able to forge it.
   */
  source?: 'dashboard' | 'api';
  parametersSchema: Record<string, unknown>;
  executor: ToolExecutor;
}

/** A committed tool version, as returned by {@link ToolsNamespace.commitVersion}/{@link ToolsNamespace.getVersion}. */
export interface ToolVersionDetail {
  id: string;
  toolId: string;
  versionNumber: number;
  description: string | null;
  /** Release note for humans. Never read by the resolver, so never seen by the model. */
  changelog: string | null;
  source: ToolVersionSource;
  parametersSchema: unknown;
  executor: ToolExecutor;
  createdBy: string;
  createdAt: string;
  /**
   * Present ONLY on the tool's first version — both `production` and `staging` are
   * minted and point at it. Every later commit returns no `aliases` at all, and
   * {@link ToolsNamespace.getVersion} never includes it either way.
   */
  aliases?: ToolAliasDetail[];
  /** Present only when this commit has a `changelog` but no `description`. */
  warnings?: string[];
}

/** A tool version in {@link ToolsNamespace.listVersions}'s page — omits `parametersSchema`/`executor`. */
export interface ToolVersionListItem {
  id: string;
  toolId: string;
  versionNumber: number;
  description: string | null;
  changelog: string | null;
  source: ToolVersionSource;
  createdBy: string;
  createdAt: string;
}

/** Result of {@link ToolsNamespace.listVersions} — a page of a tool's versions, newest first. */
export interface ToolVersionListResult {
  data: ToolVersionListItem[];
  total: number;
  page: number;
  limit: number;
}

/** Query params for {@link ToolsNamespace.listVersions}. All optional. */
export interface ListToolVersionsOptions {
  page?: number;
  limit?: number;
}

/** A tool alias's resolved state, as returned by {@link ToolsNamespace.promoteAlias}. */
export interface ToolAliasDetail {
  id: string;
  alias: string;
  versionId: string;
  versionNumber: number;
  updatedAt: string;
}

/** Query params for {@link ToolsNamespace.analytics}. Both bounds are optional ISO-8601 datetimes. */
export interface ToolAnalyticsOptions {
  since?: string;
  until?: string;
}

/** Aggregated call stats for one tool over the requested window. */
export interface ToolStat {
  toolName: string;
  calls: number;
  /** 0..1. */
  errorRate: number;
  p50Ms: number | null;
  p95Ms: number | null;
}

/** Result of {@link ToolsNamespace.analytics} — one entry per tool that had calls in the window. */
export interface ToolAnalyticsResult {
  data: ToolStat[];
}

/** Trace options shared by `chat()` and `runToolLoop()`. */
export interface TraceOptions {
  traceId?: string;
  /**
   * Nests this call's `llm` span under a span you reported — sent as `x-parent-span-id`
   * on the gateway path and as `parentSpanId` on a BYO span. Inside `traces.step` it is
   * set to the open step for you.
   */
  parentSpanId?: string;
  sessionId?: string;
  name?: string;
  /** Tags attached to the trace. Union-merged on append. */
  tags?: string[];
  /** JSON metadata attached to the trace. Shallow-merged on append. */
  metadata?: Record<string, unknown>;
}

/** Options for runToolLoop. */
export interface RunToolLoopOptions {
  model: string;
  messages: Message[];
  /**
   * Tools declared with `acrux.tool`. Reconciled with the catalog, then run locally.
   *
   * `AcruxTool<never>` rather than a wildcard: a handler taking `{ city: string }` is
   * assignable to one taking `never` (parameter contravariance), so any declared tool
   * fits here while the array itself stays type-safe.
   */
  tools?: AcruxTool<never>[];
  /** Raw OpenAI-shaped definitions, sent inline. These always route to `dispatch`. */
  toolDefs?: ToolDefinition[];
  /** Catalog references. An `http` executor runs on the platform; a `client` one needs a runner. */
  toolRefs?: ToolRef[];
  /**
   * Tool name → the function that runs it, for catalog tools whose executor is `client`.
   * The way to run a prompt's own client tools without writing a dispatcher:
   *
   * ```ts
   * await hub.gateway.runPromptWithTools(rendered, {
   *   messages,
   *   clientTools: { search_flights },
   * });
   * ```
   *
   * Only `client` tools belong here — an `http` tool runs on the platform, and naming one
   * warns that the function will never be called. Unlike `tools`, nothing is written to
   * the catalog: the definition, the binding's alias or pin, and the version stamp on the
   * tool span all stay the catalog's. Each function receives one object of the tool's
   * arguments, exactly as an `acrux.tool` handler does.
   */
  clientTools?: Record<string, (args: Record<string, unknown>) => Promise<unknown> | unknown>;
  /**
   * Runs one tool call the app implements itself. Needed only for `toolDefs` and for
   * `client` refs with no matching `tools` or `clientTools` entry — reach for it when the
   * tool names are not known until runtime.
   */
  dispatch?: (name: string, args: Record<string, unknown>) => Promise<unknown> | unknown;
  /**
   * Reconcile `tools` with the catalog before the first model call. Default `true`.
   * Pass `false` when a deploy step already synced them and the loop should make no
   * catalog writes.
   */
  sync?: boolean;
  /** Max round-trips before stopping (default 10). */
  maxIterations?: number;
  temperature?: number;
  maxTokens?: number;
  /**
   * Sent as `reasoning_effort` — how hard a reasoning model thinks before answering.
   * See {@link ReasoningEffort}.
   */
  reasoningEffort?: ReasoningEffort;
  /**
   * Further fields added to every round's request body, as on `chat()` — the same keys
   * are refused with `VALIDATION_ERROR`. This is how a provider-specific field reaches a
   * tool loop, for example Anthropic extended thinking on a BYO `anthropic` provider:
   * `maxTokens: 4000, extraBody: { thinking: { type: 'enabled', budget_tokens: 1024 } }`.
   * Anthropic needs `maxTokens` above `budget_tokens`, and the SDK's default is 1024, so
   * set both. Anthropic's thinking blocks are kept on the turn's first tool call and sent
   * back before its `tool_use`, so later rounds keep working. On Anthropic, a request that
   * carries `responseFormat` leaves `thinking` out: the SDK sends `responseFormat` as a
   * forced tool, which Anthropic refuses with thinking on.
   */
  extraBody?: Record<string, unknown>;
  /**
   * Structured-output format for the loop's final answer. May be combined with
   * `tools`/`toolDefs`/`toolRefs`: when it is, the SDK runs the tool-gathering loop
   * with the format stripped, then one follow-up call with `responseFormat` set and
   * no tools to shape the typed answer — both on one trace (see
   * {@link ResponseFormat} for why the gateway cannot take both on one request).
   */
  responseFormat?: ResponseFormat;
  /**
   * Auto-report an `llm` span per model round-trip plus a `tool` span per
   * `dispatch` call, batched into one trace via {@link acruxcore.trace} once the
   * loop ends. Default `true`. Pass `false` to disable, or `{ traceId }` to
   * append to a trace you already have instead of minting a new one.
   */
  trace?: boolean | TraceOptions;
  /** Per-call BYO override; wins over the client's config.provider. */
  provider?: ProviderConfig;
  /**
   * Per-call gateway controls — retry count and whether fallback may run. See
   * {@link GatewayControl}. Sent only on a gateway call.
   */
  gateway?: GatewayControl;
  /** From renderPrompt().versionId; stamped on every llm span this loop records. */
  promptVersionId?: string;
  /**
   * The variables the messages were rendered from, stamped on every `llm` span this
   * loop records. See {@link ChatOptions.variables} — same field, same reasons.
   */
  variables?: Record<string, unknown>;
  /**
   * Stream the loop as typed {@link ToolLoopEvent}s instead of awaiting the result, so a
   * UI can show model text as it arrives and render a running tool as its own state:
   *
   * ```ts
   * for await (const event of await hub.gateway.runToolLoop({ model, messages, tools, stream: true })) {
   *   if (event.type === 'content') process.stdout.write(event.delta);
   *   else if (event.type === 'tool_call') console.log(`[${event.name}]`);
   * }
   * ```
   *
   * The last event of a successful stream is `done`, carrying the same
   * {@link RunToolLoopResult} the unstreamed call returns. The trace is identical either
   * way — the gateway files one `llm` span per round, streamed or not.
   */
  stream?: boolean;
}

/**
 * Options for `runPromptWithTools` — everything {@link RunToolLoopOptions} takes, minus
 * the two things the render result supplies, each still overridable by passing it.
 */
export interface RunPromptWithToolsOptions extends Omit<RunToolLoopOptions, 'model' | 'messages'> {
  /** Overrides the prompt version's bound model. */
  model?: string;
  /** Overrides the rendered messages. */
  messages?: Message[];
}

/** Result of runToolLoop: the final assistant text + the full transcript + iteration count. */
export interface RunToolLoopResult {
  content: string;
  messages: Message[];
  iterations: number;
  stoppedAtLimit: boolean;
  /** The trace id spans were reported under, or undefined when `trace: false`. */
  traceId?: string;
}

/**
 * One event from a streaming tool loop (`runToolLoop({ ..., stream: true })`),
 * discriminated on `type`.
 *
 * A union rather than raw text deltas because a UI needs to render "running
 * get_weather…" as its own state, not as more model text.
 *
 * `content` deltas arrive from *every* round, not only the final one: whether a round
 * turns out to be the last is only known once its `finish_reason` arrives, so holding a
 * round back would withhold the final answer — the one thing streaming exists to
 * deliver. Use `round` to tell a mid-loop preamble ("let me check the weather") from the
 * answer: a preamble is followed by a `tool_call` event on the same round.
 */
export type ToolLoopEvent =
  | {
      type: 'content';
      /** The text fragment. Concatenate these to rebuild the round's message. */
      delta: string;
      /** 0-based loop round this fragment came from. */
      round: number;
    }
  | {
      type: 'tool_call';
      /** Matches the `tool_result` event that follows. */
      id: string;
      /** Catalog name of the tool being called. */
      name: string;
      /** The model's arguments, already parsed from their JSON string. */
      arguments: Record<string, unknown>;
      round: number;
    }
  | {
      type: 'tool_result';
      /** The id of the `tool_call` event this answers. */
      id: string;
      name: string;
      /** Whatever the tool returned; `undefined` when it threw. */
      result?: unknown;
      /**
       * The failure message when the tool threw. The loop then stops and the error is
       * rethrown out of the iteration, so this event is the last chance to show what
       * went wrong before that.
       */
      error?: string;
      round: number;
    }
  | {
      type: 'done';
      /** Exactly what the non-streaming `runToolLoop` would have returned. */
      result: RunToolLoopResult;
    };

/** Response metadata the gateway stamps on every `/gateway/chat/completions` call. */
export interface GatewayCallMeta {
  requestId: string | null;
  provider: string | null;
  model: string | null;
  /** Parsed from `x-gateway-cost-usd`; null when absent (e.g. streaming, unpriced model). */
  costUsd: number | null;
  cache: string | null;
  /**
   * The trace this call's `llm` span landed in (from `x-gateway-trace-id`), or null
   * when the gateway recorded no span. `runToolLoop` reuses this to keep every
   * round-trip in one trace.
   */
  traceId: string | null;
  /**
   * The opaque ref of the `llm` span the gateway recorded (from `x-gateway-span-id`),
   * or null. `runToolLoop` uses it to nest each round's `tool` spans under it.
   */
  spanRef: string | null;
}

/** Token usage as returned by the gateway's OpenAI-shaped `usage` object. */
export interface ChatUsage {
  promptTokens?: number;
  completionTokens?: number;
  totalTokens?: number;
  /**
   * The part of `promptTokens` the provider served from its prompt cache — a subset, not
   * an addition. Set only when the provider reported a count above zero. Read from the
   * gateway's flat `usage.cached_tokens`, or a provider's `usage.prompt_tokens_details`.
   */
  cachedTokens?: number;
  /**
   * The part of `completionTokens` a reasoning model spent thinking before it answered —
   * a subset, not an addition. Set only when the provider reported a count above zero.
   */
  reasoningTokens?: number;
}

/**
 * How hard a reasoning model should think before it answers, sent as the OpenAI-shaped
 * `reasoning_effort` field. The named values are the common ones; any other string is
 * passed through unchanged, since providers add levels faster than an SDK release ships.
 * A model that does not reason ignores it, or the provider rejects it.
 */
export type ReasoningEffort = 'none' | 'minimal' | 'low' | 'medium' | 'high' | (string & {});

/** Options for {@link acruxcore.chat} — a single, non-looping gateway completion call. */
/**
 * Per-call gateway controls, sent as the request body's `gateway` object.
 *
 * These govern what the **gateway** does with your call upstream. They are a
 * different layer from the client constructor's {@link acruxcoreConfig.maxRetries},
 * which only retries the SDK's own HTTP request to AcruxCore and never changes how
 * many times a provider is called.
 *
 * Ignored on a BYO-provider call: that path never reaches an AcruxCore gateway, so
 * there is nothing to control, and the object is not sent to the provider.
 */
export interface GatewayControl {
  /**
   * How many extra times the gateway may call the **same model on the same
   * credential** after a transient failure (a `429`, a `5xx`, or a network error).
   * `0` to `5`; the gateway's own default is 1. `0` turns same-model retries off
   * without touching the fallback chain — the setting for a call that is not safe
   * to repeat.
   *
   * Not honoured on a streaming call: a stream commits to a deployment as soon as
   * its first chunk arrives, so there is nothing left to retry.
   */
  maxRetries?: number;
  /**
   * Whether a failed model may hand off to the next model in its fallback chain
   * (default `true`). `false` means "this model or nothing": the failure comes back
   * as an error instead of a different model's answer. It does not disable retries,
   * because a retry is the same model.
   */
  fallback?: boolean;
}

export interface ChatOptions {
  model: string;
  messages: Message[];
  tools?: ToolDefinition[];
  toolRefs?: ToolRef[];
  toolChoice?: ToolChoice;
  /** Structured-output format. Mutually exclusive with `tools`/`toolChoice` — see {@link ResponseFormat}. */
  responseFormat?: ResponseFormat;
  temperature?: number;
  maxTokens?: number;
  /**
   * Sent as `reasoning_effort` — how hard a reasoning model thinks before answering.
   * See {@link ReasoningEffort}.
   */
  reasoningEffort?: ReasoningEffort;
  /** When true, `chat()` returns an async iterable of {@link ChatChunk} instead of a {@link ChatResult}. */
  stream?: boolean;
  /**
   * Further OpenAI fields (`top_p`, `seed`, `stop`, …) added to the request body, on the
   * gateway and the BYO path alike. A key a named option already set, or `model`,
   * `messages` or `stream`, is refused with `VALIDATION_ERROR` before anything is sent.
   * The gateway forwards only fields it knows and names the rest in its
   * `x-gateway-params-ignored` response header; a BYO provider receives every one.
   */
  extraBody?: Record<string, unknown>;
  /** Per-call BYO override; wins over the client's config.provider. */
  provider?: ProviderConfig;
  /**
   * Per-call gateway controls — retry count and whether fallback may run. See
   * {@link GatewayControl}. Sent only on a gateway call.
   */
  gateway?: GatewayControl;
  /** From renderPrompt().versionId; stamped on the llm span for lineage. */
  promptVersionId?: string;
  /**
   * The variables the messages were rendered from. Recorded on the `llm` span, never
   * sent to a BYO provider (it is our field, not OpenAI's).
   *
   * Worth passing whenever `promptVersionId` is set, because the two are one fact
   * together: an evaluation dataset example *is* the variables plus the version, so a
   * run that names a version without them can never seed one. Alongside a version id
   * these are lineage only — the messages are already rendered and are not re-rendered.
   *
   * Without a `promptVersionId` on a gateway call, the gateway instead treats them as
   * render input and fills `{{ placeholders }}` in the messages you sent.
   */
  variables?: Record<string, unknown>;
  /**
   * Auto-report a trace for this call. Default `true` when `provider` is set
   * (nothing else will trace a BYO call); default `false` otherwise (unchanged —
   * the gateway already records its own trace for every completion). Pass
   * `{ traceId, sessionId? }` instead of a bare `true` to append this call to a
   * trace/session from an earlier call — e.g. several manual chat() calls that
   * make up one application-level "turn".
   */
  trace?: boolean | TraceOptions;
}

/** Result of a non-streaming {@link acruxcore.chat} call. */
export interface ChatResult {
  id: string;
  model: string;
  /** The assistant's text content; null when the turn only calls tools. */
  content: string | null;
  /** The full assistant message, including any `tool_calls` (never auto-dispatched). */
  message: AssistantMessage;
  finishReason: string | null;
  usage?: ChatUsage;
  /** Metadata from the gateway's `x-gateway-*` response headers. */
  gateway: GatewayCallMeta;
}

/** One SSE chunk from a streaming {@link acruxcore.chat} call. */
export interface ChatChunk {
  id: string;
  model: string;
  delta: {
    role?: string;
    content?: string;
    /**
     * Tool-call fragments, when the model is calling tools. Each frame carries a piece:
     * `index` correlates them, `id` and `function.name` arrive once, and
     * `function.arguments` accumulates a JSON string across frames — so nothing here is
     * usable until the stream ends. `runToolLoop({ stream: true })` does that assembly
     * (and the dispatching) for you.
     */
    tool_calls?: {
      index?: number;
      id?: string;
      type?: 'function';
      function?: { name?: string; arguments?: string };
      /** Gemini's thought signature, on the frame that starts the call. See `ToolCall.extra_content`. */
      extra_content?: Record<string, unknown>;
    }[];
  };
  finishReason: string | null;
}

/** A thumbs rating: 1 is up, -1 is down. The API refuses any other number with a 400. */
export type FeedbackRating = 1 | -1;

/** Input to {@link acruxcore.submitFeedback}. At least one of rating/label/comment is required. */
export interface FeedbackInput {
  traceId: string;
  /** Attaches to one span instead of the whole trace; omit for whole-trace feedback. */
  spanId?: string;
  /** A thumb: 1 is up, -1 is down. Omit it for feedback with no thumb. */
  rating?: FeedbackRating;
  label?: string;
  comment?: string;
  source?: 'user' | 'developer' | 'end_user' | 'api';
}

/** Input to {@link acruxcore.updateFeedback}. Omitted fields keep their existing value. */
export interface FeedbackUpdateInput {
  traceId: string;
  feedbackId: string;
  /** A thumb, or null to clear it. */
  rating?: FeedbackRating | null;
  label?: string | null;
  comment?: string | null;
}

/** A feedback row as returned by the traces feedback endpoints. */
export interface FeedbackResult {
  id: string;
  traceId: string;
  spanId: string | null;
  rating: number | null;
  label: string | null;
  comment: string | null;
  source: string;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
}

/** Trace header, as returned by `GET /traces/:id` and `GET /traces`. */
export interface TraceSummary {
  id: string;
  name: string | null;
  sessionId: string | null;
  /** The end user the trace was tagged with, or `null`. */
  userId: string | null;
  status: string;
  startedAt: string;
  endedAt: string | null;
  spanCount: number;
  totalCostUsd: number | null;
  totalTokens: number | null;
  durationMs?: number;
}

/** One span in the tree returned by `GET /traces/:id`, nested via `children`. */
export interface TraceSpan {
  spanId: string;
  parentSpanId: string | null;
  kind: SpanKind;
  name: string;
  status: SpanStatus;
  startedAt: string;
  endedAt: string | null;
  latencyMs: number | null;
  model: string | null;
  provider: string | null;
  promptTokens: number | null;
  completionTokens: number | null;
  totalTokens: number | null;
  costUsd: number | null;
  promptVersionId: string | null;
  gatewayRequestId: string | null;
  errorMessage: string | null;
  attributes: Record<string, unknown>;
  tags: string[];
  metadata: Record<string, unknown>;
  payload?: { input?: unknown; output?: unknown };
  children: TraceSpan[];
}

/** Result of {@link acruxcore.getTrace} — the trace header plus its span tree. */
export interface GetTraceResult {
  trace: TraceSummary;
  spans: TraceSpan[];
}

/** Result of {@link acruxcore.listTraces} — a page of trace summaries. */
export interface ListTracesResult {
  data: TraceSummary[];
  /**
   * Matching traces, counted up to the page's offset plus 10,000. When more match,
   * this is that limit and {@link ListTracesResult.totalCapped} is true.
   */
  total: number;
  /**
   * True when more traces match than `total`, which is then a lower bound. Absent from an
   * API older than this field.
   */
  totalCapped?: boolean;
  page: number;
  limit: number;
}

/** Which part of a trace {@link ListTracesOptions.q} searches. */
export type TraceSearchScope = 'all' | 'input' | 'output' | 'name';

/**
 * What kind of failure a span recorded — the platform's own classification, filtered on
 * with {@link ListTracesOptions.errorType}.
 */
export type SpanErrorType =
  | 'transport'
  | 'http_status'
  | 'tool_declared'
  | 'schema_mismatch'
  | 'transform'
  | 'provider_error';

/** Query params for {@link acruxcore.listTraces}. All optional. */
export interface ListTracesOptions {
  from?: string;
  to?: string;
  status?: SpanStatus;
  model?: string;
  sessionId?: string;
  /** Traces tagged with this end user. */
  userId?: string;
  /** Traces with a span using this exact prompt version. */
  promptVersionId?: string;
  /**
   * Traces with a span using ANY version of this prompt. Use it when several
   * versions have shipped and the question is about the prompt, not a version.
   */
  promptId?: string;
  minLatencyMs?: number;
  minCostUsd?: number;
  minTokens?: number;
  /**
   * Free text. Searches trace and span names, span attributes, and the captured
   * request and response — so a run can be found by a phrase from the
   * conversation. Payload text is only searchable where payload capture was on.
   */
  q?: string;
  /** Narrows {@link ListTracesOptions.q} to one side of the exchange. Default `all`. */
  qIn?: TraceSearchScope;
  /** Traces with a span that failed this way. */
  errorType?: SpanErrorType;
  /**
   * Traces with a span carrying this `errorCode` — the team's own slug, as a tool
   * declared it with `ToolResult.error(...)`.
   */
  errorCode?: string;
  /**
   * `true` for traces with a span carrying a warning, `false` for traces with none. A
   * warned trace is usually `status: 'ok'`, so this is how to find one.
   */
  hasWarning?: boolean;
  /** Traces carrying **all** of these tags. */
  tags?: string[];
  /** Traces whose metadata has every one of these key/value pairs. */
  metadata?: Record<string, string>;
  page?: number;
  limit?: number;
}

/**
 * Configuration for the acruxcore client.
 * All fields are optional; constructor falls back to environment variables,
 * then to built-in defaults. `apiKey` and `baseUrl` throw if neither is provided.
 */
export interface acruxcoreConfig {
  /** API key for authentication. Fallback: process.env.ACRUXCORE_API_KEY */
  apiKey?: string;
  /** Base URL of the acruxcore API. Fallback: process.env.ACRUXCORE_BASE_URL */
  baseUrl?: string;
  /**
   * How long a rendered prompt stays fresh, in milliseconds. Default: 60_000 (60 seconds).
   * Renders are cached per (api key, prompt, alias, variables). Set to `0` to disable
   * caching entirely — every `renderPrompt` call then goes to the API.
   */
  cacheTtl?: number;
  /** Maximum number of LRU cache entries. Default: 500. Set by the first constructor call. */
  maxCacheSize?: number;
  /** Number of retries on transient failure. Default: 1 (2 total attempts). */
  maxRetries?: number;
  /** Milliseconds to wait between retries. Default: 500. */
  retryInterval?: number;
  /**
   * Most trace spans held in memory while the server is unreachable, before the oldest are
   * dropped. Default: 20_000. Raise it to cover longer outages, at the cost of memory.
   */
  maxQueuedSpans?: number;
  /** Client-level BYO default. A per-call `provider` on chat()/runToolLoop() overrides this. */
  provider?: ProviderConfig;
}

/**
 * Machine-readable error codes thrown by acruxcore operations.
 * Use `instanceof acruxcoreError` + `error.code` for programmatic handling.
 */
export type acruxcoreErrorCode =
  | 'MISSING_API_KEY'    // Constructor: no apiKey in args or env
  | 'MISSING_BASE_URL'   // Constructor: no baseUrl in args or env
  | 'NETWORK_ERROR'      // All retries exhausted (network-level failure)
  | 'API_ERROR'          // Non-retryable HTTP error (4xx, or 5xx after retries)
  | 'MISSING_VARIABLES'  // 400: template has variables not supplied by caller
  | 'VALIDATION_ERROR'   // Arguments the SDK can reject before sending (e.g. a tool binding with no target)
  | 'TOOL_SCHEMA_ERROR'  // tool(): parameters are neither a zod schema nor a JSON Schema object
  | 'MISSING_DISPATCH'   // runToolLoop: a tool has no implementation to run
  | 'ZOD_NOT_AVAILABLE'  // A zod schema was given but zod could not be imported
  | 'PROVIDER_ERROR'     // BYO: non-2xx response from the caller's own provider endpoint
  | 'OTEL_NOT_AVAILABLE'          // otel.register(): OTel peer dependencies not installed
  | 'UNKNOWN_INSTRUMENTOR'        // otel.register(): instrument name outside SUPPORTED_FRAMEWORKS
  | 'INSTRUMENTOR_NOT_INSTALLED' // otel.register(): framework or OpenInference package missing
  | 'STREAM_ENDED';               // agents.run(): the run's event stream closed before the run finished

/** What a reported span represents. Mirrors the API's `span_kind` enum. */
export type SpanKind = 'llm' | 'tool' | 'retrieval' | 'embedding' | 'agent' | 'chain' | 'other' | 'rerank' | 'decision';

/** Terminal status of a reported span. Mirrors the API's `span_status` enum. */
export type SpanStatus = 'ok' | 'error' | 'unset';

/**
 * One OTel-shaped span to report via {@link acruxcore.trace}. `spanId` is a
 * caller-chosen opaque id, unique within its trace; `parentSpanId` links to
 * another span's `spanId`. `input`/`output` are stored only if the team (or this
 * request) has payload capture enabled.
 */
export interface IngestSpan {
  spanId: string;
  parentSpanId?: string;
  name: string;
  kind?: SpanKind;
  status?: SpanStatus;
  /** ISO-8601 datetime with a timezone offset (or `Z`). */
  startTime: string;
  /** ISO-8601 datetime; if present must be >= startTime. */
  endTime?: string;
  model?: string;
  provider?: string;
  /**
   * Token counts. `cachedTokens` is the part of `promptTokens` served from the provider's
   * prompt cache; the server prices it at the cached input rate, so leaving it out bills
   * every prompt token at the full rate. It may not exceed `promptTokens`.
   */
  usage?: { promptTokens?: number; completionTokens?: number; totalTokens?: number; cachedTokens?: number };
  costUsd?: number;
  promptVersionId?: string;
  /**
   * The prompt variables behind this span's `input`. Stored beside the payload and read
   * back when feedback on the trace is turned into an evaluation dataset example, which
   * is why a self-reported `llm` span wants it whenever `promptVersionId` is set.
   */
  variables?: unknown;
  input?: unknown;
  output?: unknown;
  attributes?: Record<string, unknown>;
  error?: string;
}

/**
 * Input to {@link acruxcore.trace}. Omit `traceId` to mint a new trace; supply a
 * traceId returned by a previous call (or minted by the gateway) to append.
 * `tags`/`metadata` are set on creation; appending to an existing trace merges
 * them (union tags, shallow-merge metadata) rather than overwriting.
 */
export interface TraceInput {
  traceId?: string;
  sessionId?: string;
  /** The end user the trace belongs to (up to 255 characters); delete their traces with `traces.deleteTraces({ userId })`. */
  userId?: string;
  name?: string;
  /** Per-trace override to force payload capture on, regardless of the team default. */
  capturePayloads?: boolean;
  tags?: string[];
  metadata?: Record<string, unknown>;
  spans: IngestSpan[];
}

/** Result of {@link acruxcore.trace} — the resolved trace id. */
export interface TraceResult {
  traceId: string;
}

/** Options for {@link TracesNamespace.analytics}. All optional; window defaults to the last 30 days. */
export interface AnalyticsOptions {
  /** ISO date/datetime — inclusive lower bound on `startedAt`. */
  from?: string;
  /** ISO date/datetime — exclusive upper bound on `startedAt`. */
  to?: string;
  /**
   * Aggregation dimension. Defaults server-side to `'day'`. `'span_name'` gives one bucket
   * per step name inside your traces. A gateway call sent without a span name is named
   * after the requested model; a span named with its own start time goes into one
   * `'(unnamed)'` bucket.
   */
  groupBy?: 'day' | 'model' | 'session' | 'prompt_version' | 'span_name';
  /** Narrows to spans of one kind. */
  kind?: SpanKind;
  /** Narrows to spans reported with this exact model string. */
  model?: string;
}

/** p50/p95/p99 latency in milliseconds. Each is `null` when the group has no timed spans. */
export interface LatencyPercentiles {
  p50: number | null;
  p95: number | null;
  p99: number | null;
}

/** Aggregate metrics shared by the range-wide totals and each grouped bucket. */
export interface AnalyticsTotals {
  requests: number;
  /** Fraction (0..1) of spans with `status: 'error'` — NOT a percentage. */
  errorRate: number;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  /** Null-cost spans sum as 0, so this is never null itself. */
  costUsd: number;
  latencyMs: LatencyPercentiles;
}

/** One grouped bucket — `key` is a day string, model name, session id, or prompt-version label. */
export interface AnalyticsBucket extends AnalyticsTotals {
  key: string;
}

/** Median and p99 of one trace's summed span cost (USD). Each is `null` when the window has no trace. */
export interface CostPerTrace {
  p50: number | null;
  p99: number | null;
}

/** Result of {@link TracesNamespace.analytics}. */
export interface AnalyticsResult {
  /** Resolved window start, `YYYY-MM-DD`. */
  from: string;
  /** Resolved window end, `YYYY-MM-DD`. */
  to: string;
  groupBy: 'day' | 'model' | 'session' | 'prompt_version' | 'span_name';
  totals: AnalyticsTotals;
  /**
   * The distribution of cost per trace, over spans that match the same window and filters.
   * Absent from servers older than this SDK.
   */
  costPerTrace?: CostPerTrace;
  /**
   * One entry per distinct group key that occurred in the window. A bucket whose
   * group key is null (e.g. a span with no model) is omitted here entirely, even
   * though it is still counted in `totals`.
   */
  buckets: AnalyticsBucket[];
}

/** Result of {@link TracesNamespace.listFacets} — the team's distinct tags and metadata keys. */
export interface TraceFacets {
  tags: string[];
  metadataKeys: string[];
}

/** Result of {@link TracesNamespace.getFacetValues} — the team's distinct values for one metadata key. */
export interface FacetValuesResult {
  values: string[];
}

/** Result of {@link TracesNamespace.getSettings} / {@link TracesNamespace.updateSettings}. */
export interface TraceSettings {
  capturePayloads: boolean;
  /** Null until the team's settings row has ever been written (lazy default). */
  updatedAt: string | null;
}

/** Options for {@link TracesNamespace.getFeedbackSummary}. All optional; window defaults to the last 30 days. */
export interface FeedbackSummaryOptions {
  /** ISO date/datetime — inclusive lower bound. */
  from?: string;
  /** ISO date/datetime — exclusive upper bound. */
  to?: string;
  /** Aggregation dimension. Defaults server-side to `'prompt_version'`. */
  groupBy?: 'prompt_version' | 'model';
}

/** One grouped bucket in {@link FeedbackSummaryResult}. */
export interface FeedbackBucket {
  key: string;
  /**
   * Readable name for the bucket: the model name, or `"<prompt name> v<n>"`
   * when grouping by prompt version (`key` stays the raw version UUID).
   */
  label: string;
  /**
   * Prompt owning this version, for linking a bucket back to its prompt.
   * Null when grouping by model, or when the version id no longer resolves.
   */
  promptId: string | null;
  count: number;
  /** Mean of non-null ratings in the bucket; null when the bucket has no ratings. */
  avgRating: number | null;
  /** Count of feedback rows with `rating < 0` (thumbs-down). */
  downCount: number;
}

/**
 * Result of {@link TracesNamespace.getFeedbackSummary}. A group key with no
 * feedback yet is simply absent from `buckets`, never a zeroed entry.
 */
export interface FeedbackSummaryResult {
  groupBy: 'prompt_version' | 'model';
  buckets: FeedbackBucket[];
}

/** Options for {@link TracesNamespace.listFeedback}. */
export interface ListFeedbackOptions {
  page?: number;
  /** Capped at 100 server-side. */
  limit?: number;
  /** `'up'` (rating above 0), `'down'` (below 0), or `'none'` (no rating). */
  rating?: 'up' | 'down' | 'none';
  /** Only feedback on traces that ran a version of this prompt. */
  promptId?: string;
}

/** Result of {@link TracesNamespace.listFeedback} — team-wide, newest-first, paginated. */
export interface FeedbackListResult {
  data: FeedbackResult[];
  total: number;
  page: number;
  limit: number;
}

/**
 * Result of {@link TracesNamespace.getTraceFeedback} — every feedback row for one
 * trace. Unlike {@link FeedbackListResult}, this envelope carries no `total`/`page`/
 * `limit`: it is a full, unpaginated list scoped to a single trace.
 */
export interface TraceFeedbackResult {
  data: FeedbackResult[];
}

/**
 * One rolled-up session — a distinct `sessionId` for the team, with its trace
 * count, summed cost/tokens, and activity time span.
 */
export interface SessionSummary {
  sessionId: string;
  traceCount: number;
  /** Null when none of the session's traces carried a cost. */
  totalCostUsd: number | null;
  totalTokens: number;
  /** ISO — earliest `startedAt` among the session's traces. */
  firstAt: string;
  /** ISO — latest `startedAt` among the session's traces. */
  lastAt: string;
}

/**
 * One trace inside a session, as returned nested in {@link SessionDetailResult}.
 * Deliberately NOT {@link TraceSummary}: this shape additionally carries `tags`,
 * which `TraceSummary` (from `GET /traces`/`GET /traces/:id`) does not have.
 */
export interface SessionTraceItem {
  id: string;
  name: string | null;
  sessionId: string | null;
  status: string;
  startedAt: string;
  endedAt: string | null;
  spanCount: number;
  totalCostUsd: number | null;
  totalTokens: number;
  tags: string[];
}

/** Options for {@link SessionsNamespace.list}. All optional; window defaults to the last 30 days. */
export interface SessionListOptions {
  /** ISO date/datetime — inclusive lower bound on trace activity. */
  from?: string;
  /** ISO date/datetime — exclusive upper bound on trace activity. */
  to?: string;
  page?: number;
  /** Capped at 100 server-side; default 20. */
  limit?: number;
  /** Case-insensitive substring match on the session id. */
  q?: string;
}

/** Result of {@link SessionsNamespace.list} — paginated, one entry per session. */
export interface SessionListResult {
  data: SessionSummary[];
  total: number;
  page: number;
  limit: number;
}

/** Result of {@link SessionsNamespace.get} — one session's summary plus its traces. */
export interface SessionDetailResult {
  session: SessionSummary;
  traces: SessionTraceItem[];
}
