import type { AgentKnowledgeBaseInput, AgentRun, AgentRunEvent, AgentRunStatus, AgentStep, KnowledgeBaseKind } from '@/api';

/** Most knowledge bases one agent may search (the API's limit). */
export const MAX_AGENT_KNOWLEDGE_BASES = 5;

/**
 * @param status - A run's status.
 * @returns The label and badge tone to show for it.
 */
export function runStatusView(status: AgentRunStatus): { label: string; tone: 'default' | 'muted' | 'warn' | 'prod' } {
  switch (status) {
    case 'succeeded':
      return { label: 'Succeeded', tone: 'prod' };
    case 'failed':
      return { label: 'Failed', tone: 'warn' };
    case 'max_steps':
      return { label: 'Hit step limit', tone: 'warn' };
    default:
      return { label: 'Running', tone: 'default' };
  }
}

/**
 * @param usd - A cost in US dollars, or null when the model has no price.
 * @returns e.g. `$0.0012`, `<$0.0001`, or `—` when unpriced.
 */
export function formatCost(usd: number | null): string {
  if (usd === null) return '—';
  if (usd === 0) return '$0';
  if (usd < 0.0001) return '<$0.0001';
  return usd < 0.01 ? `$${usd.toFixed(4)}` : `$${usd.toFixed(2)}`;
}

/** An agent's knowledge-base choice in the editor: the base and how this agent searches it. */
export type KbChoice = AgentKnowledgeBaseInput;

/**
 * @param knowledgeBaseId - The base to attach.
 * @returns A new attachment with the API's defaults: 5 results, no reranker, no decision model.
 */
export function newKbChoice(knowledgeBaseId: string): KbChoice {
  return { knowledgeBaseId, topK: 5, rerankModelId: null, deciderModelId: null, deciderThreshold: 0.5 };
}

/**
 * The tool name the API will give a base, for a card that is not saved yet. A copy of
 * `baseToolName` in `apps/api/src/agents/kb-tool-name.ts`: change both together. A saved
 * attachment shows the API's own `toolName` instead.
 *
 * @param name - The base's name.
 * @param kind - `documents` gives `search_<slug>`, `tables` gives `query_<slug>`.
 * @returns e.g. `search_product_docs`; the slug is lower snake case, at most 50 characters,
 *   and `knowledge` when the name has no letters or digits.
 */
export function previewToolName(name: string, kind: KnowledgeBaseKind): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 50)
    .replace(/_+$/g, '');
  return `${kind === 'tables' ? 'query' : 'search'}_${slug || 'knowledge'}`;
}

/** A save error placed next to the field that caused it, on one knowledge card. */
export interface CardErrors {
  rerank?: string;
  decider?: string;
}

/**
 * Finds the cards a failed agent save is about, so the error shows next to the field. The
 * API probes a decision or rerank model only when it is new for its base, so
 * `DECISIONS_UNSUPPORTED` and `RERANK_PROBE_FAILED` point at the cards whose model changed
 * since the last save (every card with one, when none changed).
 *
 * @param code - The API error code.
 * @param message - The API error message, shown as is.
 * @param choices - The attachments that were sent.
 * @param saved - The attachments as last saved; empty for a new agent.
 * @returns Errors by knowledge base id, or null when the error is not about one field.
 */
export function cardErrorsFor(
  code: string,
  message: string,
  choices: KbChoice[],
  saved: ReadonlyArray<{ id: string; deciderModelId: string | null; rerankModelId: string | null }>,
): Record<string, CardErrors> | null {
  const field = code === 'DECISIONS_UNSUPPORTED' ? 'decider' : code === 'RERANK_PROBE_FAILED' ? 'rerank' : null;
  if (!field) return null;
  const idOf = field === 'decider' ? 'deciderModelId' : 'rerankModelId';
  const withModel = choices.filter((c) => c[idOf] !== null);
  const changed = withModel.filter((c) => saved.find((s) => s.id === c.knowledgeBaseId)?.[idOf] !== c[idOf]);
  const out: Record<string, CardErrors> = {};
  for (const c of changed.length > 0 ? changed : withModel) out[c.knowledgeBaseId] = { [field]: message };
  return Object.keys(out).length > 0 ? out : null;
}

/** One user message and the agent's work on it, as the chat shows it. */
export interface ChatTurn {
  runId: string | null;
  message: string;
  steps: AgentStep[];
  output: string | null;
  traceId: string | null;
  status: AgentRunStatus;
  error: { code: string; message: string } | null;
}

/**
 * @param run - A stored run.
 * @returns The turn for it.
 */
export function turnFromRun(run: AgentRun): ChatTurn {
  return {
    runId: run.id,
    message: run.input.message ?? '',
    steps: run.steps,
    output: run.output,
    traceId: run.traceId,
    status: run.status,
    error: run.error,
  };
}

/**
 * Folds one streamed event into the live turn. The final event carries the stored run,
 * which replaces the steps collected so far.
 *
 * @param turn - The turn so far.
 * @param event - The next event.
 * @returns The updated turn.
 */
export function applyRunEvent(turn: ChatTurn, event: AgentRunEvent): ChatTurn {
  switch (event.type) {
    case 'run.started':
      return { ...turn, runId: event.runId, traceId: event.traceId };
    case 'step.llm':
      return { ...turn, steps: [...turn.steps, { kind: 'llm', content: event.content, toolCalls: event.toolCalls }] };
    case 'step.tool':
      return { ...turn, steps: [...turn.steps, { kind: 'tool', name: event.name, ok: event.ok, preview: event.preview }] };
    case 'run.completed':
      return { ...turnFromRun(event.run), message: turn.message };
    case 'run.failed':
      return event.run
        ? { ...turnFromRun(event.run), message: turn.message, error: event.error }
        : { ...turn, status: 'failed', error: event.error };
    default:
      return turn;
  }
}

/**
 * Shortens a tool call's JSON arguments for a one-line label.
 *
 * @param args - The arguments as the model sent them (a JSON string).
 * @param max - Longest result, in characters.
 * @returns e.g. `query: "refund policy"`.
 */
export function summarizeArguments(args: string, max = 80): string {
  let text = args;
  try {
    const parsed = JSON.parse(args) as unknown;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      text = Object.entries(parsed as Record<string, unknown>)
        .map(([k, v]) => `${k}: ${JSON.stringify(v)}`)
        .join(', ');
    }
  } catch {
    // Not JSON: show it as the model sent it.
  }
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/**
 * Parses the optional variables box in the chat.
 *
 * @param text - What the user typed; blank means no variables.
 * @returns The object, or an error message when it is not a JSON object.
 */
export function parseVariables(text: string): { ok: true; value: Record<string, unknown> } | { ok: false; error: string } {
  if (!text.trim()) return { ok: true, value: {} };
  try {
    const value = JSON.parse(text) as unknown;
    if (value && typeof value === 'object' && !Array.isArray(value)) return { ok: true, value: value as Record<string, unknown> };
  } catch {
    // fall through
  }
  return { ok: false, error: 'Variables must be a JSON object, like {"tone": "friendly"}.' };
}
