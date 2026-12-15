/**
 * Frontend copies of the API's response/request DTOs.
 *
 * Hand-maintained to match `apps/api/src/**\/*.types.ts`. All timestamps are
 * strings (JSON-serialized `Date`). If a second consumer ever needs these,
 * promote to a shared `packages/types` (see the design spec, §12).
 */

export type Role = 'owner' | 'admin' | 'editor' | 'viewer';
/** Roles that are grantable via invite/role-edit (owner is signup-only). */
export type GrantableRole = 'admin' | 'editor' | 'viewer';

export interface User {
  id: string;
  email: string;
  displayName: string | null;
}

export interface Team {
  id: string;
  name: string;
}

export interface Me {
  user: User;
  team: Team;
  role: Role;
}

/** One team the current user belongs to (GET /auth/teams). */
export interface TeamMembership {
  id: string;
  name: string;
  role: Role;
}

export interface AuthResponse {
  user: User;
  team: Team;
}

export type MessageRole = 'system' | 'user' | 'assistant';

/** One part of a message that holds an image (issue #573): a text template or an image link template. */
export type MessagePart =
  | { type: 'text'; text: string }
  | { type: 'image_url'; image_url: { url: string; detail?: 'auto' | 'low' | 'high' } };

export interface Message {
  role: MessageRole;
  /** A template string, or a list of text and image parts (only a `user` message may hold an image). */
  content: string | MessagePart[];
  /** Anthropic prompt-cache marker: cache the prompt up to and including this message. */
  cache_control?: { type: 'ephemeral' };
}

// ── Gateway: tool-calling chat messages (TC5) ───────────────────────────────
/** Roles accepted by the gateway's tool-calling-capable chat endpoint. */
export type ChatRole = 'system' | 'user' | 'assistant' | 'tool';

/** A model-emitted tool call (arguments is a JSON-encoded string, per OpenAI). */
export interface ToolCall {
  id: string;
  type: 'function';
  function: { name: string; arguments: string };
}

/** OpenAI-shaped tool (function) definition sent in `CompletionBody.tools`. */
export interface ToolDefinition {
  type: 'function';
  function: { name: string; description?: string; parameters?: Record<string, unknown> };
}

/**
 * A chat message for the gateway's tool-calling loop. Distinct from {@link Message}
 * (which backs prompt-template editing, where `content` is always a non-null
 * string) because assistant tool-call messages may carry `content: null` and
 * `tool` messages must echo back a `tool_call_id`.
 */
export interface ChatMessage {
  role: ChatRole;
  /** Text, or text and image parts (a `user` message only), or null for a tool-call-only assistant turn. */
  content: string | MessagePart[] | null;
  tool_calls?: ToolCall[];
  tool_call_id?: string;
}

export interface Paginated<T> {
  data: T[];
  total: number;
  /**
   * Set by lists that stop counting (the trace lists): true when more rows match than
   * `total`, which is then a lower bound.
   */
  totalCapped?: boolean;
  page: number;
  limit: number;
}

// ── Prompts ───────────────────────────────────────────────────────────────
export interface Prompt {
  id: string;
  name: string;
  description: string | null;
  teamId: string;
  createdBy: string;
  createdAt: string;
}

export interface PromptListItem {
  id: string;
  name: string;
  description: string | null;
  createdAt: string;
}

// ── Versions ──────────────────────────────────────────────────────────────
export interface VersionListItem {
  id: string;
  versionNumber: number;
  variables: string[];
  createdBy: string;
  createdAt: string;
  /** Bound default model's current publicName, or null if unbound/deleted (#12). */
  model: string | null;
}

export interface VersionDetail {
  id: string;
  promptId: string;
  versionNumber: number;
  messages: Message[];
  variables: string[];
  createdBy: string;
  createdAt: string;
  /** Bound default model's current publicName, or null if unbound/deleted (#12). */
  model: string | null;
}

/** Body for POST /prompts/:id/versions. */
export interface CommitVersionInput {
  promptId: string;
  messages: Message[];
  /** Optional default model publicName to bind on this version (#12); omitted = unbound. */
  model?: string | null;
}

/** GET /prompt-versions/:versionId — resolves a version UUID to its prompt + raw messages. */
export interface VersionByIdResponse {
  promptId: string;
  promptName: string;
  versionNumber: number;
  messages: { role: MessageRole; content: string }[];
  variables: string[];
  /** OpenAI-shaped tool definitions attached to this version (TC3 FAQ Q4). */
  tools: ToolDefinition[];
  /** Bound default model's current publicName, or null if unbound/deleted (#12). */
  model: string | null;
}

// ── Aliases ───────────────────────────────────────────────────────────────
export interface AliasDetail {
  id: string;
  alias: string;
  versionId: string;
  versionNumber: number;
  updatedAt: string;
}

// ── Diff ──────────────────────────────────────────────────────────────────
export interface DiffResponse {
  diff: string;
  fromVersion: number;
  toVersion: number;
}

// ── Audit ─────────────────────────────────────────────────────────────────
export interface AuditEntry {
  id: string;
  event: string;
  actor: { id: string; email: string };
  metadata: Record<string, unknown> | null;
  createdAt: string;
  /** The prompt the event belongs to; null on a team-wide event, absent on the
   *  prompt endpoint where it would be the prompt already in the URL. */
  promptId?: string | null;
  /** The member the event was performed *on* (role change, removal). Resolved by
   *  the team-wide endpoint only; null or absent elsewhere. */
  target?: { id: string; email: string } | null;
}

/** One person who appears in a team's audit trail, with how many events they wrote. */
export interface AuditActor {
  id: string;
  email: string;
  eventCount: number;
}

/**
 * `GET /onboarding`: which getting-started steps the active team has finished.
 * Every flag is about the team, not the signed-in user.
 */
export interface OnboardingStatus {
  credential: boolean;
  model: boolean;
  /** A member's personal key, a team key, or a gateway virtual key exists. */
  apiKey: boolean;
  /** A gateway request or a trace has arrived. */
  firstRequest: boolean;
}

/** Server-side narrowing for the team-wide audit trail. Both fields are AND-ed. */
export interface TeamAuditFilters {
  /** `AuditEvent` names to include; empty or omitted means every event. */
  events?: string[];
  /** Restrict to one actor's events. */
  actorId?: string;
}

// ── API keys (personal + team share these shapes) ──────────────────────────
export interface ApiKeyListItem {
  id: string;
  name: string | null;
  lastFour: string;
  createdAt: string;
}

export interface ApiKeyCreated {
  id: string;
  key: string;
  name: string | null;
  createdAt: string;
}

// ── Team members & invites ─────────────────────────────────────────────────
export interface MemberListItem {
  userId: string;
  email: string;
  role: Role;
  joinedAt: string;
}

export interface InviteListItem {
  id: string;
  token: string;
  role: GrantableRole;
  invitedBy: string;
  /** Address the invite was emailed to, or null for a copy-link invite. */
  email: string | null;
  expiresAt: string;
  createdAt: string;
}

// ── Export (single version) ─────────────────────────────────────────────────
export interface PromptExport {
  name: string;
  description: string | null;
  messages: Message[];
  variables: string[];
}

// ── Gateway: provider connections (BYOK) ────────────────────────────────────
/**
 * `jina` and `cohere` serve rerank models only: they have no chat endpoint here and no model
 * list. An `openai_compatible` connection (OpenRouter) serves rerank models as well as the rest.
 */
export type ProviderKind = 'openai' | 'anthropic' | 'gemini' | 'openai_compatible' | 'runware' | 'jina' | 'cohere';

/**
 * Optional routing hints stored inside a connection's `config` JSONB (G5).
 * `models` is an allow-list restricting which models this connection serves.
 */
export interface ConnectionConfig {
  base_url?: string;
  priority?: number;
  weight?: number;
  models?: string[];
  [k: string]: unknown;
}

/** A provider connection as returned by the API — the secret is never included. */
export interface ProviderConnection {
  id: string;
  provider: ProviderKind;
  label: string;
  keyLastFour: string;
  config: ConnectionConfig;
  /**
   * True on the free plan's connection ("Free models"), which the server owns: the team cannot
   * edit, delete or list models on it.
   */
  managed: boolean;
  /** When a real call through this key last succeeded; null until one has. Only a verified key unlocks the free plan. */
  verifiedAt: string | null;
  /** Why the key check failed; sent only on the create and update responses, null otherwise. */
  verifyError?: string | null;
  /**
   * Why the key could not be tested yet (no model on it), as a neutral next step; sent only on
   * the create and update responses, null otherwise.
   */
  verifyNote?: string | null;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

/**
 * Response of `POST /gateway/connections/:id/verify`: one real call through the key. Passed,
 * failed (`error`), or not tested yet (`note`, when the key has no model to call).
 */
export interface ConnectionVerifyResult {
  verified: boolean;
  /** The provider's reason when the key was tried and failed; null otherwise. */
  error: string | null;
  /** Why the key could not be tested yet, as a neutral next step; null otherwise. */
  note: string | null;
}

export interface CreateConnectionInput {
  provider: ProviderKind;
  label: string;
  apiKey: string;
  config?: ConnectionConfig;
}

export interface UpdateConnectionInput {
  label?: string;
  apiKey?: string;
  config?: ConnectionConfig;
}

// ── Gateway: model registry ─────────────────────────────────────────────────
/** A registered model (deployment): public name → upstream model → credential + price. */
/** One model a provider credential can call, from GET /gateway/connections/:id/models. */
export interface ListedProviderModel {
  id: string;
  /** USD per 1M tokens, present only when the provider's own list states both prices. */
  pricing?: { inputPricePerM: number; outputPricePerM: number; cachedInputPricePerM?: number };
}

/** Response of GET /gateway/connections/:id/models. A provider failure is `ok: false`, not an HTTP error. */
export interface ConnectionModelsResult {
  ok: boolean;
  models?: ListedProviderModel[];
  error?: string;
}

/** What a gateway model is for. Each model picker lists only the kind it needs. */
export type GatewayModelKind = 'chat' | 'embedding' | 'decision' | 'rerank';

export interface GatewayModel {
  id: string;
  publicName: string;
  upstreamModel: string;
  credentialId: string;
  credentialLabel: string;
  provider: string;
  inputPricePerM: number | null;
  outputPricePerM: number | null;
  /** USD per 1M cached prompt tokens; null = the provider's default cache rate. */
  cachedInputPricePerM: number | null;
  /** USD per 1,000 searches, for a rerank model billed per search; null when unset. */
  searchPricePerK: number | null;
  kind: GatewayModelKind;
  /** True on the free plan's provided models: read-only to the team, shown with a "Free" label. */
  managed: boolean;
  fallbacks: { id: string; publicName: string }[];
  createdAt: string;
  updatedAt: string;
}

export interface CreateModelInput {
  publicName: string;
  upstreamModel: string;
  credentialId: string;
  inputPricePerM?: number | null;
  outputPricePerM?: number | null;
  cachedInputPricePerM?: number | null;
  searchPricePerK?: number | null;
  /** Required: the API refuses a model with no kind (400 `VALIDATION_ERROR`). */
  kind: GatewayModelKind;
  fallbackModelIds?: string[];
}

export interface UpdateModelInput {
  publicName?: string;
  upstreamModel?: string;
  credentialId?: string;
  inputPricePerM?: number | null;
  outputPricePerM?: number | null;
  cachedInputPricePerM?: number | null;
  searchPricePerK?: number | null;
  /** Refused with 409 `MODEL_KIND_IN_USE` while the model is used as its old kind. */
  kind?: GatewayModelKind;
  fallbackModelIds?: string[];
}

/** Result of testing a model — a diagnostic ping. */
export interface ModelTestResult {
  ok: boolean;
  latencyMs?: number;
  error?: string;
}

// ── Gateway: virtual keys ───────────────────────────────────────────────────
export interface VirtualKeyListItem {
  id: string;
  name: string;
  keyLastFour: string;
  allowedModels: string[] | null;
  allowedProviders: string[] | null;
  maxRpm: number | null;
  maxTpm: number | null;
  cacheTtlSeconds: number | null;
  createdAt: string;
  revokedAt: string | null;
}

/** Create response — the plaintext `key` (`agh_sk_…`) is returned exactly once. */
export interface VirtualKeyCreated extends Omit<VirtualKeyListItem, 'revokedAt'> {
  key: string;
}

export interface CreateVirtualKeyInput {
  name: string;
  allowedModels?: string[] | null;
  allowedProviders?: string[] | null;
  maxRpm?: number | null;
  maxTpm?: number | null;
  cacheTtlSeconds?: number | null;
}

export type UpdateVirtualKeyInput = Partial<CreateVirtualKeyInput>;

// ── Gateway: budgets ────────────────────────────────────────────────────────
export type BudgetPeriod = 'day' | 'week' | 'month' | 'total';

export interface Budget {
  id: string;
  virtualKeyId: string | null;
  period: BudgetPeriod;
  limitUsd: number;
  spendUsd: number;
  resetsAt: string | null;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface CreateBudgetInput {
  virtualKeyId?: string | null;
  period: BudgetPeriod;
  limitUsd: number;
}

export interface UpdateBudgetInput {
  period?: BudgetPeriod;
  limitUsd?: number;
}

// ── Gateway: usage & request log (read-only analytics) ──────────────────────
export type UsageGroupBy = 'day' | 'model' | 'virtual_key' | 'provider';

export interface UsageTotals {
  requests: number;
  promptTokens: number;
  completionTokens: number;
  costUsd: number;
  cacheHitRate: number;
  errorRate: number;
}

export interface UsageBucket {
  key: string;
  requests: number;
  promptTokens: number;
  completionTokens: number;
  costUsd: number;
}

export interface UsageResponse {
  from: string;
  to: string;
  groupBy: UsageGroupBy;
  totals: UsageTotals;
  buckets: UsageBucket[];
}

export type RequestStatus = 'success' | 'error' | 'cache_hit';

export interface GatewayRequestItem {
  id: string;
  createdAt: string;
  virtualKeyId: string | null;
  provider: string | null;
  requestedModel: string;
  resolvedModel: string | null;
  status: RequestStatus;
  promptTokens: number;
  completionTokens: number;
  costUsd: number | null;
  latencyMs: number | null;
  cacheHit: boolean;
  promptVersionId: string | null;
  errorCode: string | null;
}

// ── Gateway: chat completions (OpenAI-compatible) ───────────────────────────
export interface ChatCompletionChoice {
  index: number;
  message: { role: string; content: string | null; tool_calls?: ToolCall[] };
  finish_reason: string | null;
}

export interface ChatCompletion {
  id: string;
  model: string;
  object: string;
  created: number;
  choices: ChatCompletionChoice[];
  usage: { prompt_tokens: number; completion_tokens: number; total_tokens: number };
}

/** Gateway telemetry parsed from the `x-gateway-*` response headers. */
export interface GatewayMeta {
  requestId: string | null;
  provider: string | null;
  model: string | null;
  costUsd: string | null;
  cache: string | null;
  rateLimitRemaining: string | null;
}

// ── Observability / Tracing (T7) ────────────────────────────────────────────
export type SpanKind = 'llm' | 'tool' | 'retrieval' | 'embedding' | 'agent' | 'chain' | 'other' | 'rerank' | 'decision';
export type SpanStatus = 'ok' | 'error' | 'unset';

/** Optional captured message bodies for a span; present only when capture is on. */
export interface SpanPayload {
  input?: unknown;
  output?: unknown;
  /** Raw prompt variables for a prompt-ref call, if the span captured any. */
  variables?: unknown;
  /**
   * Key of `TraceDetail.toolSets`: the tool list a gateway call sent the model; null when
   * it sent none.
   */
  toolSetId?: string | null;
  /** That list itself, filled in from `toolSets` by `attachToolSets` after the fetch. */
  tools?: unknown;
  /** The gateway call's `tool_choice`; null when unset. */
  toolChoice?: unknown;
}

/** A span as returned already-nested by GET /traces/:id (roots have parentSpanId === null). */
export interface Span {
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
  /** Part of promptTokens the provider served from its cache; null when not reported. */
  cachedTokens: number | null;
  costUsd: number | null;
  promptVersionId: string | null;
  gatewayRequestId: string | null;
  errorMessage: string | null;
  attributes: Record<string, unknown>;
  tags: string[];
  metadata: Record<string, unknown>;
  payload?: SpanPayload;
  /** Present only on a search step (issue #870); computed by the API when the trace is read. */
  retrieval?: RetrievalView;
  children: Span[];
}

/** One document a search step returned, normalised by the API. */
export interface RetrievedDocument {
  id: string | null;
  text: string;
  score: number | null;
  source: string | null;
  metadata: Record<string, unknown> | null;
  truncated: boolean;
  /** spanId of the earlier search step that first returned this document. */
  repeatedFromSpanId: string | null;
}

/** The search view of a span: what it searched for and what came back. */
export interface RetrievalView {
  detectedBy: 'kind' | 'marker' | 'shape';
  query: string | null;
  documents: RetrievedDocument[];
  /** Documents the step returned before the API's cap of 50. */
  documentCount: number;
  /** False when no output was stored (capture off, deleted, or the tool threw): the 0 means unknown. */
  outputCaptured: boolean;
}

/** A trace row for the list table (GET /traces) and session-detail table (GET /sessions/:id). */
export interface TraceListItem {
  id: string;
  name: string | null;
  sessionId?: string | null;
  userId?: string | null;
  status: SpanStatus;
  startedAt: string;
  endedAt: string | null;
  spanCount: number;
  totalCostUsd: number | null;
  totalTokens: number;
  durationMs?: number | null;
  tags: string[];
  /**
   * Whether any span on this run carries a warning — true for a gateway call that only
   * succeeded because it was retried or answered by a fallback model. Optional so a row
   * from an older API build still parses.
   */
  hasWarning?: boolean;
  /** Search steps in the run (issue #870); 0 = never searched. Absent on an older API. */
  searchCount?: number;
}

/** The trace summary object inside GET /traces/:id (no durationMs; compute from started/ended). */
export interface TraceSummary {
  id: string;
  name: string | null;
  sessionId: string | null;
  userId?: string | null;
  status: SpanStatus;
  startedAt: string;
  endedAt: string | null;
  spanCount: number;
  totalCostUsd: number | null;
  totalTokens: number;
  tags: string[];
  metadata: Record<string, unknown>;
}

export interface Feedback {
  id: string;
  traceId: string;
  spanId: string | null;
  rating: number | null;
  label: string | null;
  comment: string | null;
  source: string;
  createdBy: string | null;
  /**
   * The team member who posted this. Null for a row posted with a team-scoped
   * API key or by an end user, where no user sits behind it.
   */
  author: FeedbackAuthor | null;
  createdAt: string;
  updatedAt: string;
}

/** The team member behind a feedback row. */
export interface FeedbackAuthor {
  id: string;
  /** Display name, or null when they never set one — fall back to the email. */
  name: string | null;
  email: string;
}

/**
 * One online-eval rule score attached to a trace (mirrors the backend's
 * `EvalScoreDto`). `score`/`passed`/`reason`/`judgeTraceId` are all `null`
 * when the rule matched a span but payload capture was off for the team, so
 * the judge was never called.
 */
export interface EvalScoreDto {
  id: string;
  ruleId: string;
  ruleName: string;
  score: number | null;
  passed: boolean | null;
  reason: string | null;
  judgeTraceId: string | null;
  createdAt: string;
}

export interface TraceDetail {
  trace: TraceSummary;
  spans: Span[];
  /** Each distinct tool list the trace's gateway calls sent, by id; absent on an older API. */
  toolSets?: Record<string, unknown>;
  feedback: Feedback[];
  evalScores: EvalScoreDto[];
}

/** Frontend filter shape; the URL is the source of truth and hooks map these to snake_case query params. */
export interface TraceFilters {
  from?: string;
  to?: string;
  status?: SpanStatus;
  /**
   * Which kind of failure a span inside the trace recorded — `http_status`,
   * `tool_declared`, `schema_mismatch`, `provider_error`, … Separate from `status`,
   * which only says that something broke, not what.
   */
  errorType?: string;
  /**
   * The slug the tool's owner gave this failure — `location_not_found`. Free-form
   * where `errorType` is a fixed set, because the vocabulary belongs to the team
   * that writes the tools.
   */
  errorCode?: string;
  /** Whether any span carries a warning. A warned trace is usually `status: 'ok'`. */
  hasWarning?: boolean;
  model?: string;
  sessionId?: string;
  /** Traces with a span using this exact prompt version. */
  promptVersionId?: string;
  /** Traces with a span using ANY version of this prompt. */
  promptId?: string;
  minLatencyMs?: number;
  minCostUsd?: number;
  minTokens?: number;
  minScore?: number;
  maxScore?: number;
  /**
   * Free text over trace and span names, span attributes, and the captured
   * request and response.
   */
  q?: string;
  /** Narrows `q` to one part of the trace. Omitted means `all`. */
  qIn?: TraceSearchScope;
  tags?: string[];
  metadata?: Record<string, string>;
  page?: number;
  limit?: number;
}

/** Which part of a trace `q` searches. Mirrors the API's `q_in`. */
export type TraceSearchScope = 'all' | 'input' | 'output' | 'name';

/** How a feedback row's rating narrows a search. Mirrors the API's `rating`. */
export type FeedbackRatingFilter = 'up' | 'down' | 'none';

/** Response for GET /traces/facets: distinct tags + metadata keys for the team. */
export interface TraceFacets {
  tags: string[];
  metadataKeys: string[];
  /** Distinct resolved `llm` span models seen for the team — NOT `GatewayModel.publicName`. */
  models: string[];
  /** Distinct `errorCode` slugs the team's own tools have declared, for `error_code:`. */
  errorCodes: string[];
}

export interface SessionSummary {
  sessionId: string;
  traceCount: number;
  totalCostUsd: number | null;
  totalTokens: number;
  firstAt: string;
  lastAt: string;
}

export interface SessionDetail {
  session: SessionSummary;
  traces: TraceListItem[];
}

export interface SessionsParams {
  from?: string;
  to?: string;
  q?: string;
  page?: number;
  limit?: number;
}

export type AnalyticsGroupBy = 'day' | 'model' | 'session' | 'prompt_version' | 'span_name';

/** Latency percentiles in ms; null when the bucket/range has no timed spans. */
export interface LatencyPercentiles {
  p50: number | null;
  p95: number | null;
  p99: number | null;
}

export interface AnalyticsTotals {
  requests: number;
  errorRate: number;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  costUsd: number;
  latencyMs: LatencyPercentiles;
}

/** One grouped bucket (a day, model, session id, prompt-version id, or span name) — same shape as the range totals, plus `key`. */
export interface AnalyticsBucket extends AnalyticsTotals {
  key: string;
}

/** Median and p99 of one trace's summed span cost; null when the window has no trace. */
export interface CostPerTrace {
  p50: number | null;
  p99: number | null;
}

export interface TraceAnalytics {
  from: string;
  to: string;
  groupBy: AnalyticsGroupBy;
  totals: AnalyticsTotals;
  /** Absent from an API older than this field, e.g. while web and API deploy at different times. */
  costPerTrace?: CostPerTrace;
  buckets: AnalyticsBucket[];
}

/** Thumbs counts: ratings of exactly 1 and -1. */
export interface FeedbackCounts {
  up: number;
  down: number;
}

/** One online-evaluation rule's verdicts in the window. */
export interface RuleScoreSummary {
  ruleId: string;
  name: string;
  scored: number;
  passed: number;
  failed: number;
  avgScore: number | null;
}

/** One UTC day of thumbs and verdicts, summed over every rule. */
export interface ScoreDay extends FeedbackCounts {
  day: string;
  passed: number;
  failed: number;
}

/** GET /traces/analytics/scores. */
export interface TraceScores {
  from: string;
  to: string;
  feedback: FeedbackCounts;
  rules: RuleScoreSummary[];
  days: ScoreDay[];
}

export interface AnalyticsParams {
  from?: string;
  to?: string;
  groupBy?: AnalyticsGroupBy;
  kind?: SpanKind;
  model?: string;
}

export interface PostFeedbackInput {
  rating?: number;
  label?: string;
  comment?: string;
  spanId?: string;
  source?: string;
}

/**
 * Body for PATCH /traces/:id/feedback/:feedbackId. A field set to `null` clears
 * it; a field omitted leaves it unchanged; `undefined` and omission behave the
 * same over JSON, so use `null` explicitly to clear.
 */
export interface PatchFeedbackInput {
  rating?: number | null;
  label?: string | null;
  comment?: string | null;
}

// ── Evaluations: datasets (E2) ──────────────────────────────────────────────
/** A dataset row (GET /datasets list item, and the shape returned by create/update). */
export interface Dataset {
  id: string;
  teamId: string;
  name: string;
  overallFeedback: string | null;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
  exampleCount: number;
}

/** One example inside a dataset — the variable bag + rubric a candidate is judged against. */
export interface DatasetExample {
  id: string;
  datasetId: string;
  input: Record<string, unknown>;
  criteria: string | null;
  /** Prior-turn conversation reconstructed from the source session (FAQ Q19), or null. */
  history: ChatMessage[] | null;
  /** Structured reference answer that code scorers compare against, or null. */
  expected: unknown;
  sourceTraceId: string | null;
  sourceFeedbackId: string | null;
  sourcePromptVersionId: string | null;
  /**
   * The prompt version this example was captured from, already resolved to
   * readable names. Null for a hand-written row, and also null when the source
   * version has since been deleted — so this can be null while
   * `sourcePromptVersionId` is not.
   */
  sourcePrompt: SourcePromptInfo | null;
  createdAt: string;
}

/** Readable identity of the prompt version an example was captured from. */
export interface SourcePromptInfo {
  promptId: string;
  name: string;
  versionNumber: number;
  /**
   * The version's last user message as committed — raw template text, so it can
   * still contain `{{ placeholders }}`. Version-level, not example-level: every
   * example from this version carries the same string, so show it only where the
   * example has no `input` of its own. Null when the version has no user message.
   */
  lastUserMessage: string | null;
}

/** One prompt whose dataset examples don't match the run's target prompt, and how many. */
export interface MismatchedPromptInfo {
  promptId: string;
  name: string;
  exampleCount: number;
}

/** Informational (non-blocking) warning: the dataset's examples don't all match the run's target prompt. */
export interface PromptMismatchWarning {
  mismatchedPrompts: MismatchedPromptInfo[];
}

/** GET /datasets/:id — a `Dataset` plus its full example list (the list endpoint omits `examples`). */
export interface DatasetDetail extends Dataset {
  examples: DatasetExample[];
}

/** GET /datasets — no pagination fields observed; the full team list comes back in `data`. */
export interface DatasetListResponse {
  data: Dataset[];
}

export interface CreateDatasetInput {
  name: string;
  overall_feedback?: string;
}

/**
 * POST /datasets/:id/examples — one hand-authored example. `input` is the raw
 * prompt VARIABLE bag, re-rendered against whichever template a run targets;
 * `criteria` is that example's judge rubric.
 */
export interface AddDatasetExampleInput {
  input: Record<string, unknown>;
  criteria?: string;
  /** Optional prior-turn conversation, OpenAI chat-message shape. */
  history?: unknown[];
  /** Optional structured reference answer (any JSON) for code scorers in a local run. */
  expected?: unknown;
}

/** POST /datasets/:id/examples/bulk — at most 500 rows, all-or-nothing. */
export interface BulkAddExamplesInput {
  examples: AddDatasetExampleInput[];
}

/** Response of the bulk import: rows written and the dataset's total afterwards. */
export interface BulkAddExamplesResult {
  added: number;
  example_count: number;
}

/** PATCH /datasets/:id — all fields optional; `overall_feedback: null` explicitly clears it. */
export interface UpdateDatasetInput {
  name?: string;
  overall_feedback?: string | null;
}

/**
 * POST /datasets/from-feedback response. NOTE the intentional casing quirk
 * (documented in docs/api/datasets.mdx): this endpoint
 * returns snake_case `overall_feedback`/`example_count`, unlike every other
 * dataset endpoint (`GET /datasets`, `GET /datasets/:id`, `PATCH /datasets/:id`)
 * which return camelCase `overallFeedback`/`exampleCount`. Not a typo — keep
 * this type's field names exactly as the wire returns them.
 */
export interface CreateDatasetFromFeedbackResult {
  id: string;
  name: string;
  overall_feedback: string | null;
  example_count: number;
  skipped: { feedbackId: string; reason: string }[];
}

/**
 * Result of `POST /datasets/:id/examples/from-feedback`. Snake_case
 * `example_count` for the same reason {@link CreateDatasetFromFeedbackResult}
 * uses it — the from-feedback endpoints return the wire shape as written.
 *
 * `added` can be 0 without an error: a selected row already in the dataset, or
 * one with no captured variables, is reported in `skipped` rather than failing
 * the call.
 */
export interface AddExamplesFromFeedbackResult {
  added: number;
  example_count: number;
  skipped: { feedbackId: string; reason: string }[];
  /**
   * How many rows the criteria matched in total. Present only for a `filter`
   * request, and above the API's 100-row ceiling it exceeds what was processed.
   */
  matched?: number;
}

/**
 * Body for the two `from-feedback` endpoints' row selector. Exactly one of the
 * two fields — the API rejects both together and neither.
 */
export interface FeedbackSelector {
  feedback_ids?: string[];
  /** Snake_case filter object; build it with `filterStateToBody`. */
  filter?: Record<string, unknown>;
}

/** Body for POST /datasets/:id/examples/from-feedback. */
export type AddExamplesFromFeedbackInput = FeedbackSelector;

export interface CreateDatasetFromFeedbackInput extends FeedbackSelector {
  name: string;
  overall_feedback?: string;
}

// ── Evaluations: experiments & runs (E3) ────────────────────────────────────
export interface CreateExperimentInput {
  dataset_id: string;
  prompt_id?: string;
  /** Evaluate a server-side agent instead of prompt versions; send no prompt, versions or models with it. */
  agent_id?: string;
  name?: string;
  version_ids?: string[];
  models?: string[];
  alias?: string;
  /** The model that grades every result: a team-registered model name. Required; the server has no default judge. */
  judge_model: string;
  /** A team prompt that grades instead of the built-in judge. Omit for the built-in judge. */
  judge_prompt_id?: string;
}

/** Resolved (prompt-version × model) sweep persisted on the experiment. */
export interface ExperimentConfig {
  versionIds: string[];
  models: string[];
  /** The experiment's judge model; absent only on experiments saved before judges were chosen. */
  judgeModel?: string;
  /** The custom judge prompt, when one was chosen. */
  judgePromptId?: string;
}

/** A run summary as nested inside an `Experiment` (no grid/results — see `Run` for that). */
export interface ExperimentRunSummary {
  id: string;
  experimentId: string;
  status: string;
  startedAt: string | null;
  endedAt: string | null;
  error: string | null;
  createdAt: string;
}

/** An experiment, with its runs (newest first) — populated on list, get, and create alike. */
export interface Experiment {
  id: string;
  teamId: string;
  datasetId: string;
  promptId: string | null;
  name: string | null;
  config: ExperimentConfig;
  createdBy: string | null;
  createdAt: string;
  runs: ExperimentRunSummary[];
  promptMismatchWarning?: PromptMismatchWarning;
}

export interface ExperimentListResponse {
  data: Experiment[];
}

/** `POST /runs/:id/rejudge` response (issue #639). */
export interface RejudgeRunResponse {
  run_id: string;
  /** `running` when judge jobs were queued; the run's unchanged status when none were. */
  status: RunStatus;
  /** How many results were sent back to the judge. */
  rejudging: number;
}

/**
 * Response for both `POST /experiments/:id/runs` and `POST
 * /prompts/:promptId/optimize` — both endpoints enqueue a run and return
 * immediately. The wire shape is snake_case `run_id` (verified via curl and
 * the controller's manual `res.json({ run_id, status })`), unlike the
 * `RunDetailDto`'s camelCase fields returned by `GET /runs/:id`.
 */
export interface StartRunResponse {
  run_id: string;
  status: string;
  /** Present on an optimize start: the model resolved to do the rewriting. */
  optimizer_model?: string;
  prompt_mismatch_warning?: {
    mismatched_prompts: Array<{ prompt_id: string; name: string; example_count: number }>;
  };
}

/** One resolved (prompt-variant × model) cell inside a run's grid. */
export interface RunGridCell {
  cellKey: string;
  /** `local` for a run whose app and scorers ran in the caller's SDK. */
  variantKind: 'version' | 'candidate' | 'local' | 'agent';
  promptVersionId?: string;
  promptCandidateId?: string;
  /** Set on an `agent` cell: the agent the run evaluated. */
  agentId?: string;
  variantLabel: string;
  model: string;
}

export interface RunResultsSummary {
  total: number;
  succeeded: number;
  errored: number;
}

export type RunStatus = 'queued' | 'running' | 'succeeded' | 'failed';

/** GET /runs/:id — the full run detail, including its resolved grid and result counts. */
export interface Run {
  id: string;
  /** Absent from APIs older than local runs; treat absent as `evaluation`. */
  kind?: RunKind;
  experimentId: string;
  /** The dataset the run graded; only runs sharing it can be compared per example. */
  datasetId: string;
  status: RunStatus;
  startedAt: string | null;
  endedAt: string | null;
  error: string | null;
  createdAt: string;
  grid: RunGridCell[];
  exampleCount: number;
  results: RunResultsSummary;
}

/**
 * Whether a run swept explicit prompt versions, optimizer-drafted candidates,
 * or ran the caller's own app and scorers through the SDK (`local`).
 */
export type RunKind = 'evaluation' | 'optimize' | 'local';

/** Per-run result counts on a run-history row. `scored` ≤ `succeeded` — an example without criteria is never judged. */
export interface RunListResultCounts {
  total: number;
  succeeded: number;
  errored: number;
  scored: number;
}

/** Who started a run. Null for a run started by a team-scoped API key. */
export interface RunListStarter {
  id: string;
  /** Display name, falling back to the email address. */
  name: string;
  email: string;
}

/**
 * One row of `GET /runs` — the run-history list. `avgScore`/`passRate`/
 * `topVariantLabel` are null (never `0`) until the run has a scored result, the
 * same "unscored is not zero" rule the comparison report follows.
 */
export interface RunListItem {
  id: string;
  status: RunStatus;
  kind: RunKind;
  experimentId: string;
  experimentName: string | null;
  datasetId: string;
  datasetName: string;
  promptId: string | null;
  promptName: string | null;
  variantCount: number;
  modelCount: number;
  exampleCount: number;
  results: RunListResultCounts;
  /** Mean judge score, 0–100. */
  avgScore: number | null;
  /** Share of scored results that passed, 0–1. */
  passRate: number | null;
  topVariantLabel: string | null;
  startedBy: RunListStarter | null;
  createdAt: string;
  startedAt: string | null;
  endedAt: string | null;
  durationMs: number | null;
}

/** Query params for `GET /runs` (wire/snake_case shape). */
export interface RunListFilters {
  status?: RunStatus;
  dataset_id?: string;
  prompt_id?: string;
  page?: number;
  limit?: number;
}

// ── Evaluations: comparison report + cell drill-down (E5/E6) ───────────────
/**
 * One entry on the report's prompt-variant axis. The backend's aggregator
 * (`report.aggregate.ts`) never sets a `promptCandidateId` here — a candidate
 * variant is identified only by `variantLabel`; correlate back to a
 * `PromptCandidate` via `Run.grid` (`RunGridCell.promptCandidateId`) instead.
 */
export interface RunReportVariant {
  variantKind: 'version' | 'candidate' | 'local' | 'agent';
  promptVersionId?: string;
  variantLabel: string;
  /** The version behind the label, so `production` can show as "v1 (production)". Absent from older APIs. */
  versionNumber?: number | null;
  isProductionBaseline: boolean;
}

/**
 * A cell's score/pass-rate delta vs. the same-model production-baseline
 * cell. `null` on the baseline cell itself. `label: 'unknown'` when either
 * side has zero scored examples — the delta is not computable, not zero.
 */
export interface RunReportDelta {
  score: number | null;
  passRate: number | null;
  label: 'improved' | 'regressed' | 'flat' | 'unknown';
}

/** One (variantLabel × model) cell of the report matrix, with its aggregates. */
export interface RunReportCell {
  cellKey: string;
  variantLabel: string;
  model: string;
  isProductionBaseline: boolean;
  avgScore: number | null;
  passRate: number | null;
  exampleCount: number;
  scoredCount: number;
  unscoredCount: number;
  /** Examples whose candidate call failed (part of `unscoredCount`). Absent from older APIs. */
  erroredCount?: number;
  /** The commonest reason the cell's examples went unscored, or null when all scored. */
  unscoredReason?: { message: string; count: number } | null;
  deltaVsBaseline: RunReportDelta | null;
  /** Per-name aggregates of a local run's scores; empty on a server-side cell. Absent from older APIs. */
  namedScores?: RunReportNamedScore[];
}

/** One named score's aggregate over a cell (a local run's `items_exact`, a judge score, …). */
export interface RunReportNamedScore {
  name: string;
  /** Mean 0–100, or null when no result carries a value for it. */
  avgScore: number | null;
  /** Share passed, 0–1, or null. */
  passRate: number | null;
  scoredCount: number;
}

/** One named score on a local result, 0–100. `score` is null when the scorer raised. */
export interface RunNamedScore {
  name: string;
  score: number | null;
  passed: boolean | null;
  reason: string | null;
}

/** The top-ranked scored cell. `model` is advisory (FAQ Q11) — recorded, not pinned. */
export interface RunReportWinner {
  cellKey: string;
  variantLabel: string;
  model: string;
  avgScore: number;
}

/** GET /runs/:id/report — the full (variant × model) comparison matrix. */
export interface RunReport {
  runId: string;
  status: RunStatus;
  models: string[];
  variants: RunReportVariant[];
  cells: RunReportCell[];
  leaderboard: string[];
  winner: RunReportWinner | null;
  /** The judge that graded this run. Both fields are null for runs created before it was recorded. */
  judge?: { model: string | null; promptVersionId: string | null };
  /** The commonest reason a result has no score, counted over the whole run. Absent from older servers. */
  unscoredReason?: { message: string; count: number } | null;
  /**
   * Optimize runs only: why each rewrite the optimizer wrote but the run dropped was
   * dropped. Empty when all were kept; null otherwise; absent from older servers.
   */
  optimizerRejections?: string[] | null;
}

/**
 * One dataset example's row inside a cell drill-down: the produced output,
 * judge verdict, and the two traces (generation + judge call) behind it.
 * `score`/`passed`/`reason`/`traceId`/`judgeTraceId` are `null` when the
 * example is unscored (judge parse-error or no criterion) — never a fake
 * `0`/`false`.
 */
export interface RunCellExample {
  exampleId: string;
  input: Record<string, unknown>;
  criteria: string | null;
  /** Prior-turn history frozen at run-start (FAQ Q19), or null. */
  history: ChatMessage[] | null;
  output: unknown;
  /**
   * Why this cell produced nothing, or null when it ran. Distinct from
   * `reason`, which is the judge's verdict and stays null when there was
   * nothing to judge.
   */
  errorMessage: string | null;
  score: number | null;
  passed: boolean | null;
  reason: string | null;
  traceId: string | null;
  judgeTraceId: string | null;
  /** The example's structured reference answer, or null. Absent from older APIs. */
  expected?: unknown;
  /** A local result's named scores; empty on a server-side result. Absent from older APIs. */
  scores?: RunNamedScore[];
}

/** GET /runs/:id/cells/:cellKey — on-demand drill-down for one grid cell. */
export interface RunCellDetail {
  cellKey: string;
  variantLabel: string;
  model: string;
  examples: RunCellExample[];
}

// ── Evaluations: per-example comparison of two cells ───────────────────────
/** How one example moved from the base cell to the target cell, decided on pass/fail. */
export type RunCompareChange = 'improved' | 'regressed' | 'unchanged' | 'unscored' | 'missing';

/** One side of a compared example. */
export interface RunCompareSide {
  output: unknown;
  errorMessage: string | null;
  score: number | null;
  passed: boolean | null;
  reason: string | null;
  traceId: string | null;
  /** A local result's named scores; empty on a server-side result. */
  scores?: RunNamedScore[];
}

/**
 * One dataset example paired across the two cells. A side is null when that cell has
 * no result for the example (`change: 'missing'`).
 */
export interface RunCompareExample {
  exampleId: string;
  input: Record<string, unknown>;
  criteria: string | null;
  /** The example's structured reference answer, or null. */
  expected?: unknown;
  base: RunCompareSide | null;
  target: RunCompareSide | null;
  /** `target.score - base.score`, or null when either is missing. */
  scoreDelta: number | null;
  change: RunCompareChange;
}

/** Which cell a side of the comparison came from: its run and its grid coordinates. */
export interface RunCompareCellRef {
  runId: string;
  cellKey: string;
  variantLabel: string;
  model: string;
}

/** GET /runs/:id/compare */
export interface RunCompare {
  base: RunCompareCellRef;
  target: RunCompareCellRef;
  /** The named score the examples were classified on; null for each result's primary score. */
  score?: string | null;
  /** Every score name either side carries, for the score picker. Empty for server-side runs. */
  scoreNames?: string[];
  counts: Record<RunCompareChange, number>;
  examples: RunCompareExample[];
}

// ── Evaluations: optimize loop + promote (E6) ───────────────────────────────
export interface OptimizeInput {
  dataset_id: string;
  models: string[];
  /**
   * The model that writes the candidate rewrites — distinct from `models`,
   * which is what they are then tested on. Omitted, the API defaults to the
   * first entry of `models`.
   */
  optimizer_model?: string;
  /** Team prompt supplying the optimizer's instructions; omitted uses the built-in ones. */
  optimizer_prompt_id?: string;
  /** Team prompt the judge grades with instead of the built-in judge; omitted uses the built-in one. */
  judge_prompt_id?: string;
  draft_count?: number;
  /** The model that grades every candidate and baseline result: a team-registered model name. Required. */
  judge_model: string;
  alias?: string;
}

export interface PromoteCandidateInput {
  prompt_candidate_id: string;
  alias?: string;
}

/** POST /runs/:id/promote response — the newly-committed version + the alias moved onto it. */
export interface PromoteCandidateResult {
  version: VersionDetail;
  alias: AliasDetail;
}

/**
 * GET /runs/:id/candidates/:candidateId response (E7 Task 5) — one
 * optimizer-drafted candidate's own template and rationale, read by the
 * promote-review dialog before a human confirms `POST /runs/:id/promote`.
 */
export interface CandidateDetail {
  id: string;
  promptId: string;
  messages: Message[];
  rationale: string | null;
  label: string;
  createdAt: string;
  /** The version it was committed as, to test or to promote; null until then. Absent on older APIs. */
  versionNumber?: number | null;
}

/** POST /runs/:id/candidates/:candidateId/commit — a candidate committed as a version, no alias moved. */
export interface CommitCandidateResult {
  /** The prompt's name — the key an app renders it by. */
  promptName: string;
  version: VersionDetail;
  /** False when it had been committed before; the same version comes back. */
  created: boolean;
}

/** Dimension GET /traces/feedback/summary is grouped by. */
export type FeedbackGroupBy = 'prompt_version' | 'model';

/** One grouped bucket in the summary — a prompt version id or a model name. */
export interface FeedbackBucket {
  key: string;
  /** Readable name: the model, or `"<prompt name> v<n>"` for a prompt version. */
  label: string;
  /** Owning prompt, for linking a prompt-version bucket. Null when grouped by model. */
  promptId: string | null;
  count: number;
  avgRating: number | null;
  downCount: number;
}

/** Response for GET /traces/feedback/summary. */
export interface FeedbackSummary {
  groupBy: FeedbackGroupBy;
  buckets: FeedbackBucket[];
}

export interface FeedbackSummaryParams {
  from?: string;
  to?: string;
  groupBy?: FeedbackGroupBy;
}

/**
 * Filters and pagination for GET /traces/feedback (the team-wide raw feed, T10).
 *
 * Extends `TraceFilters` because every trace filter applies here and describes
 * the feedback row's trace. The four fields below describe the critique itself.
 * One exception to the shared meaning: `from`/`to` window the feedback row, not
 * its trace.
 */
export interface FeedbackFeedParams extends TraceFilters {
  rating?: FeedbackRatingFilter;
  source?: string;
  label?: string;
  hasComment?: boolean;
}

/** A named, team-visible filter set for the trace or feedback list. */
export interface SavedView {
  id: string;
  surface: string;
  name: string;
  /** The raw filter query string, stored verbatim and handed back as-is. */
  query: string;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
}

/** Body for POST /trace-views. */
export interface CreateSavedViewInput {
  surface: 'traces' | 'feedback';
  name: string;
  query: string;
}

/** `updatedAt` is null until the team's row has ever been written (lazy default). */
export interface TraceSettings {
  capturePayloads: boolean;
  updatedAt: string | null;
}

export interface UpdateTraceSettingsInput {
  capturePayloads: boolean;
}

// ── Notification preferences ─────────────────────────────────────────────────
/** The coarse categories a user can turn off, per team. */
export type NotificationCategory =
  | 'budget_alerts'
  | 'agent_leads'
  | 'connection_health'
  | 'eval_runs'
  | 'eval_rules'
  | 'membership'
  | 'weekly_digest';

/**
 * Every category with a resolved boolean. The API always returns a complete map —
 * a category with no stored row resolves to `true` server-side — so the UI never
 * has to default a missing key.
 */
export type NotificationPreferences = Record<NotificationCategory, boolean>;

export interface NotificationPreferencesResponse {
  preferences: NotificationPreferences;
}

export interface UpdateNotificationPreferenceInput {
  category: NotificationCategory;
  enabled: boolean;
}

// ── Tool Catalog (TC1–TC5) ───────────────────────────────────────────────────
/** Discriminant for a tool version's executor: client-run vs. gateway-run HTTP call. */
export type ExecutorType = 'client' | 'http';

/** One HTTP header or query-param entry in an `http` executor. */
export interface HttpHeader {
  name: string;
  value: string;
}

/**
 * A tool version's executor. `type: 'client'` is definition-only (the caller's
 * app runs the tool); `type: 'http'` is a declarative HTTP call the gateway
 * itself performs, with optional JS pre/post transforms.
 */
export interface Executor {
  type: ExecutorType;
  url?: string;
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  headers?: HttpHeader[];
  query?: HttpHeader[];
  /** @deprecated Never applied; a non-empty value is rejected at commit. Use `requestTransform`. */
  bodyTemplate?: string;
  /** @deprecated Never applied; a non-empty list is rejected at commit. Use `{{arg.NAME}}` in a query/header value or the URL. */
  argMapping?: { arg: string; in: 'query' | 'path' | 'header' | 'body'; path?: string }[];
  requestTransform?: string;
  responseTransform?: string;
  /**
   * JS predicate deciding whether a completed call actually failed, for the case a
   * status code cannot express: HTTP 200 carrying `{"error": "location not found"}`.
   * Same `function transform(input) { … }` contract as the two transforms; receives the
   * raw `{ status, headers, body }` and returns null, or `{ type?, message }`.
   */
  failureWhen?: string;
  /** JSON Schema the transformed result must satisfy. */
  resultSchema?: Record<string, unknown>;
  /** Whether a `resultSchema` mismatch is a warning (the default) or an error. */
  resultSchemaSeverity?: 'warn' | 'error';
}

/** Where one of a tool's aliases points, as returned inline on the tool. */
export interface ToolAliasTarget {
  alias: string;
  versionNumber: number;
}

/** A tool's mutable shell (GET /tools list item and single-fetch shape). */
export interface ToolSummary {
  id: string;
  name: string;
  description: string | null;
  teamId: string;
  createdBy: string;
  createdAt: string;
  /**
   * Whether the model can actually call this tool — true once a version exists and
   * `production` points at one. A tool created without a version is a name only, and
   * resolves to nothing; without this flag the two look identical in every list.
   */
  callable: boolean;
  /** Committed versions. Zero means the tool has never been defined. */
  versionCount: number;
  /** Highest committed version number, or null when there are none. */
  latestVersionNumber: number | null;
  /** Who runs the call, from the version `production` serves. Null when not callable. */
  executorType: 'client' | 'http' | null;
  /** Every alias with the version it points at, `production` first. */
  aliases: ToolAliasTarget[];
}

/** GET /tools/:id returns the same shape as the list item — no extra fields. */
export type ToolDetail = ToolSummary;

/** Who authored a tool version. Mirrors the API's `ToolVersionSource` enum. */
export type ToolVersionSource = 'code' | 'dashboard' | 'api';

/** Full shape of one immutable tool version (single-fetch and commit responses). */
export interface ToolVersion {
  id: string;
  toolId: string;
  /** What the model reads when deciding whether to call the tool. */
  description: string | null;
  /** Release note for your team. Never shown to the model — that is `description`. */
  changelog: string | null;
  source: ToolVersionSource;
  versionNumber: number;
  parametersSchema: Record<string, unknown>;
  executor: Executor;
  createdBy: string;
  createdAt: string;
  /**
   * Non-fatal advice about the commit that just happened, e.g. a changelog with no
   * description. Absent — not empty — when there is nothing to say.
   */
  warnings?: string[];
}

/** A tool version as it appears in GET /tools/:id/versions (parametersSchema/executor omitted). */
export interface ToolVersionListItem {
  id: string;
  toolId: string;
  versionNumber: number;
  /** What the model reads when deciding whether to call the tool. */
  description: string | null;
  /** Release note for your team. Never shown to the model — that is `description`. */
  changelog: string | null;
  source: ToolVersionSource;
  createdBy: string;
  createdAt: string;
}

/** A resolved tool alias (e.g. `production`) with its target version number. */
export interface ToolAlias {
  id: string;
  alias: string;
  versionId: string;
  versionNumber: number;
  updatedAt: string;
}

/** Body for PATCH /tools/:id. At least one field must be present. */
export interface UpdateToolInput {
  name?: string;
  /** `null` clears the tool-level description. */
  description?: string | null;
}

/** Body for POST /tools/:id/versions. */
export interface CommitToolVersionInput {
  description?: string;
  changelog?: string;
  /**
   * Always `'dashboard'` from the web app. The API rejects `'code'` here, so a
   * dashboard commit can never forge code ownership.
   */
  source?: Exclude<ToolVersionSource, 'code'>;
  parametersSchema: Record<string, unknown>;
  executor: Executor;
}

/** Body for POST /tools/:id/execute — pins a version via `alias` or `versionNumber` (defaults to `production`). */
export interface ExecuteToolInput {
  arguments: Record<string, unknown>;
  alias?: string;
  versionNumber?: number;
  /** Trace correlation — nest this tool span into an existing trace (its own row otherwise). */
  traceContext?: { traceId?: string; parentSpanId?: string };
}

/** Response for POST /tools/:id/execute. */
export interface ExecuteResult {
  result: unknown;
  status: number;
  latencyMs: number;
  toolVersionId: string;
  /** Present when the call counts as failed: a 4xx/5xx, `failureWhen`, or a result-schema error. */
  error?: { type: string; message: string };
  /** Present when a check fired but the call still counts as a success (result-schema `warn`). */
  warning?: { type: string; message: string };
}

// ── Secrets (TC4) ────────────────────────────────────────────────────────────
/** Masked secret shape returned by the API — never includes the value or ciphertext. */
export interface Secret {
  id: string;
  name: string;
  lastFour: string;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

/** Body for POST /secrets. `name` is referenced as `{{secret.NAME}}` in HTTP executors. */
export interface CreateSecretInput {
  name: string;
  value: string;
}

/** GET /tools/analytics response row — one tool's aggregated calls/error-rate/latency. */
export interface ToolStat {
  toolName: string;
  calls: number;
  errorRate: number;
  p50Ms: number | null;
  p95Ms: number | null;
}

// ── Online Evaluation Rules ──────────────────────────────────────────────────
/** Match conditions for an online-eval rule, all ANDed. Empty matches every `llm` span. */
export interface EvalRuleFilter {
  promptId?: string;
  promptAlias?: string;
  model?: string;
  tags?: string[];
  sessionOnly?: boolean;
}

/** GET/POST/PATCH `/eval-rules` response shape — a rule plus today's aggregate stats. */
export interface EvalRule {
  id: string;
  name: string;
  enabled: boolean;
  kind: 'llm_judge';
  criteria: string;
  judgeModel: string | null;
  judgePromptId: string | null;
  sampleRate: number;
  dailyLimit: number | null;
  alertBelow: number | null;
  filter: EvalRuleFilter;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  todayCount: number;
  todayMeanScore: number | null;
}

/** Body for `POST /eval-rules`. `PATCH /eval-rules/:id` accepts a `Partial` of the same shape. */
export interface CreateEvalRuleInput {
  name: string;
  criteria: string;
  judgeModel: string;
  judgePromptId?: string | null;
  sampleRate?: number;
  dailyLimit?: number | null;
  alertBelow?: number | null;
  filter?: EvalRuleFilter;
  enabled?: boolean;
}

/** One row from `GET /eval-rules/:id/scores` — a persisted judge verdict for one matched span. */
export interface EvalRuleScore {
  id: string;
  ruleId: string;
  traceId: string;
  spanId: string;
  score: number | null;
  passed: boolean | null;
  reason: string | null;
  judgeTraceId: string | null;
  costUsd: number | null;
  createdAt: string;
}

/** Query params for `GET /eval-rules/:id/scores` — already camelCase, no wire-shape mapping needed. */
export interface EvalRuleScoreFilters {
  page?: number;
  limit?: number;
  minScore?: number;
  maxScore?: number;
}

/** One dry-run verdict from `POST /eval-rules/:id/preview`. Scored live against recent spans; never persisted. */
export interface EvalRulePreviewVerdict {
  spanId: string;
  traceId: string;
  score: number | null;
  passed: boolean | null;
  reason: string | null;
}

/** Body for `POST /eval-rules/:id/to-dataset` — builds a dataset from this rule's low-scoring verdicts. */
export interface ToDatasetInput {
  datasetName: string;
  threshold: number;
  limit?: number;
}

/** Response for `POST /eval-rules/:id/to-dataset`. */
export interface ToDatasetResult {
  id: string;
  exampleCount: number;
}

// ── Plan (free plan, own key, or none) ──────────────────────────────────────
/** One free-plan limit: a whole number, or null when the server set it to `unlimited`. */
export type PlanLimit = number | null;

/**
 * Which plan the team is on.
 * - `none`: this server provides no free models.
 * - `free`: free models, with limits, until the team connects a working key of its own.
 * - `own_key`: the team has a working key of its own; spreadsheet limits and locks are off, and page and
 *   document limits apply only to knowledge bases still on the free embedding model.
 */
export type PlanKind = 'none' | 'free' | 'own_key';

/** The free plan's limits as this server sets them. */
export interface FreePlanLimits {
  answersPerMonth: PlanLimit;
  websitePages: PlanLimit;
  documents: PlanLimit;
  pdfPages: PlanLimit;
  spreadsheetFiles: PlanLimit;
  /** In bytes. */
  spreadsheetBytes: PlanLimit;
}

/** What the team uses now. */
export interface PlanUsage {
  /** Answers on the free chat model since the start of this UTC month. */
  answersThisMonth: number;
  websitePages: number;
  documents: number;
  spreadsheetFiles: number;
  /** In bytes. */
  spreadsheetBytes: number;
}

/** The limits every team has, on every plan. */
export interface BaseLimits {
  /** Pages one website reads at most. */
  sitemapPages: number;
  filesPerUpload: number;
  /** Bytes per uploaded file. */
  fileBytes: number;
  pdfPages: number;
  /** Tables per spreadsheet base. */
  tableFiles: number;
  /** Bytes per spreadsheet base. */
  tablesBytes: number;
}

/** `GET /plan`: the team's plan, this server's limits and the team's usage. */
export interface PlanStatus {
  plan: PlanKind;
  /** Null when `plan` is `none`. */
  limits: FreePlanLimits | null;
  usage: PlanUsage;
  /** The team's own working key, the one that lifts the limits; null when there is none. */
  ownConnection: { id: string; provider: ProviderKind; label: string } | null;
  /** Agents still answering on the free chat model; their answers count on every plan. */
  agentsOnFreeModel: number;
  /** Knowledge bases still embedding on the free model; their pages and documents count on every plan. */
  basesOnFreeModel: number;
  baseLimits: BaseLimits;
}

/** Body of `POST /plan/move-assistants`. */
export interface MoveAssistantsInput {
  /** The team's own, verified connection. */
  connectionId: string;
  /** The provider's model id, e.g. `deepseek/deepseek-v4-flash`. */
  upstreamModel: string;
  /**
   * On a key that is not OpenRouter: the provider's embedding model id the knowledge bases are
   * re-indexed on. Left out, they stay on the free model.
   */
  embeddingModel?: string;
}

/** Response of `POST /plan/test-chat-model`: how long the answer took, or the provider's error. */
export type TestChatModelResult = { ok: true; latencyMs: number } | { ok: false; error: string };

/** Response of `POST /plan/test-embedding-model`: the vector size, or the provider's error. */
export type TestEmbeddingModelResult = { ok: true; dimensions: number } | { ok: false; error: string };

/** Response of `POST /plan/move-assistants`. */
export interface MoveAssistantsResult {
  /** The chat model created on the team's own key; null when no assistant was on the free chat model. */
  model: { id: string; publicName: string; upstreamModel: string } | null;
  /** The agents now on that model. */
  movedAgentIds: string[];
  /** The embedding model made on the key (the free one's twin on OpenRouter); null when no knowledge base moved. */
  embeddingModel: { id: string; publicName: string; upstreamModel: string } | null;
  /** The knowledge bases now on that embedding model. */
  movedKnowledgeBaseIds: string[];
  /** True when the knowledge bases are being indexed again on a new model, so search finds nothing in them for a few minutes. */
  reindexing: boolean;
}
