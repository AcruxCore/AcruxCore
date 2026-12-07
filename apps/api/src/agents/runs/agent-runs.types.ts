import { z } from 'zod';
import type { AgentRun } from '@prisma/client';
import type { ChatMessage } from '../../gateway/providers/types';
import type { GatewayCallContext } from '../../gateway/completions/completions.types';
import type { LiveChatMode } from '../../live-chat/live-chat.types';
import { holdsOnlyStorableText, isStorableText, sliceWhole } from './storable-text';

/** Longest a run may take, start to finish (300 s). */
export const AGENT_RUN_DEADLINE_MS = 300_000;
/**
 * Most tool calls one step runs. Calls past it are answered with an error instead of run, so a
 * single model reply cannot keep a run (and an anonymous widget visitor's request) busy with
 * hundreds of calls.
 */
export const MAX_TOOL_CALLS_PER_STEP = 10;
/** Longest tool result handed back to the model; the rest is cut with a marker. */
export const MAX_TOOL_RESULT_CHARS = 20_000;

/** Why a run refuses text it could not store (a NUL, or half an emoji). */
const UNSTORABLE_TEXT = 'holds a NUL character or a lone UTF-16 surrogate, which cannot be stored.';

/**
 * Body of `POST /agents/:agentRef/runs`. The message and the variables are stored as sent,
 * so text Postgres refuses is a 400 here rather than a failed write once the run started.
 */
export const StartRunSchema = z
  .object({
    message: z.string().min(1).max(100_000).refine(isStorableText, `message ${UNSTORABLE_TEXT}`).optional(),
    variables: z.record(z.unknown()).refine(holdsOnlyStorableText, `variables ${UNSTORABLE_TEXT}`).default({}),
    conversationId: z.string().uuid().optional(),
    newConversation: z.boolean().optional(),
    stream: z.boolean().optional(),
  })
  .refine((b) => !(b.conversationId && b.newConversation), {
    message: 'Send conversationId to continue a conversation, or newConversation to start one, not both.',
  });
export type StartRunDto = z.infer<typeof StartRunSchema>;

/** Query of `GET /agents/:id/runs`. */
export const ListRunsQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

/** What a run starts from. */
export interface AgentRunInput {
  /** The user's turn, appended after the prompt (and, when the prompt has a `message` variable, filling it too). */
  message?: string;
  variables?: Record<string, unknown>;
  conversationId?: string;
  newConversation?: boolean;
  /** Prior turns supplied by the caller (eval datasets), used when there is no conversation. */
  history?: ChatMessage[];
}

/** How a run is executed. */
export interface AgentRunOptions {
  source: 'dashboard' | 'api' | 'eval' | 'widget';
  /**
   * The website visitor's hashed token (widget runs only). A new conversation stores it, and
   * a conversation whose stored hash differs is refused as not found.
   */
  visitorHash?: string;
  /** The caller's gateway scope; every model and embedding call runs under it. */
  gateway: GatewayCallContext;
  createdBy?: string | null;
  /** Called for each step as it happens (the SSE stream). Must not throw. */
  onEvent?: (event: AgentRunEvent) => void;
  /** Overrides {@link AGENT_RUN_DEADLINE_MS}. */
  deadlineMs?: number;
}

/** One step of a finished run, derived from its stored messages. */
export type AgentStep =
  | { kind: 'llm'; content: string | null; toolCalls: Array<{ name: string; arguments: string }> }
  | { kind: 'tool'; name: string; ok: boolean; preview: string };

/** A run as the API returns it. */
export interface AgentRunDto {
  id: string;
  agentId: string;
  conversationId: string | null;
  status: 'running' | 'succeeded' | 'failed' | 'max_steps';
  source: string;
  input: { message: string | null; variables: Record<string, unknown> };
  output: string | null;
  stepCount: number;
  traceId: string | null;
  promptVersionId: string | null;
  model: string | null;
  totalTokens: number | null;
  costUsd: number | null;
  error: { code: string; message: string } | null;
  startedAt: string;
  endedAt: string | null;
  steps: AgentStep[];
}

/** Events a streaming run emits, in order. */
export type AgentRunEvent =
  | { type: 'run.started'; runId: string; traceId: string; conversationId: string | null }
  | { type: 'step.llm'; step: number; content: string | null; toolCalls: Array<{ name: string; arguments: string }> }
  | { type: 'step.tool'; step: number; name: string; ok: boolean; preview: string }
  | {
      type: 'run.completed';
      run: AgentRunDto;
      /** The conversation's live chat mode once the run ended (a `request_human` call may change it); null without a conversation. */
      conversationMode: LiveChatMode | null;
    }
  | {
      type: 'run.failed';
      run: AgentRunDto;
      error: { code: string; message: string };
      /** As on `run.completed`: a `request_human` call may have opened a handover before the failure. */
      conversationMode: LiveChatMode | null;
    };

const PREVIEW_CHARS = 300;

/**
 * @param content - A tool message's content.
 * @returns Whether it reports a failure (`{"error": …}`, as the runner writes one).
 */
export function isToolError(content: string): boolean {
  try {
    const v = JSON.parse(content) as unknown;
    return typeof v === 'object' && v !== null && !Array.isArray(v) && 'error' in v && Object.keys(v).length === 1;
  } catch {
    return false;
  }
}

/**
 * Rebuilds a run's steps from the messages it appended.
 *
 * @param messages - The run's stored messages.
 * @returns One step per assistant message and per tool result, in order.
 */
export function stepsFromMessages(messages: ChatMessage[]): AgentStep[] {
  const names = new Map<string, string>();
  const steps: AgentStep[] = [];
  for (const m of messages) {
    if (m.role === 'assistant') {
      const calls = (m.tool_calls ?? []).map((c) => {
        names.set(c.id, c.function.name);
        return { name: c.function.name, arguments: c.function.arguments };
      });
      steps.push({ kind: 'llm', content: typeof m.content === 'string' ? m.content : null, toolCalls: calls });
    } else if (m.role === 'tool') {
      const content = typeof m.content === 'string' ? m.content : '';
      steps.push({ kind: 'tool', name: names.get(m.tool_call_id ?? '') ?? 'unknown', ok: !isToolError(content), preview: sliceWhole(content, PREVIEW_CHARS) });
    }
  }
  return steps;
}

/**
 * @param row - A stored run.
 * @returns The API shape.
 */
export function toRunDto(row: AgentRun): AgentRunDto {
  const input = (row.input ?? {}) as { message?: string | null; variables?: Record<string, unknown> };
  return {
    id: row.id,
    agentId: row.agentId,
    conversationId: row.conversationId,
    status: row.status,
    source: row.source,
    input: { message: input.message ?? null, variables: input.variables ?? {} },
    output: row.output,
    stepCount: row.stepCount,
    traceId: row.traceId,
    promptVersionId: row.promptVersionId,
    model: row.model,
    totalTokens: row.totalTokens,
    costUsd: row.costUsd == null ? null : row.costUsd.toNumber(),
    error: (row.error as { code: string; message: string } | null) ?? null,
    startedAt: row.startedAt.toISOString(),
    endedAt: row.endedAt?.toISOString() ?? null,
    steps: stepsFromMessages((row.messages ?? []) as unknown as ChatMessage[]),
  };
}

export { PREVIEW_CHARS };
