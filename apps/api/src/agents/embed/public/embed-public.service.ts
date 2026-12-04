import { createHash } from 'node:crypto';
import { AppError, NotFoundError } from '../../../shared/errors';
import { EmbedRepository } from '../embed.repository';
import type { GatewayCallContext } from '../../../gateway/completions/completions.types';
import { AgentRunner } from '../../runs/agent-runner';
import { AgentRunsRepository } from '../../runs/agent-runs.repository';
import type { AgentRunEvent } from '../../runs/agent-runs.types';
import type { PublicEmbed } from '../embed.repository';
import { FeedbackRepository } from '../../../traces/feedback/feedback.repository';
import { visitorMessageFor, type WidgetFeedbackDto, type WidgetTurn } from './embed-public.types';

/** Events the widget receives. Nothing else from the run leaves the server. */
export type WidgetEvent =
  | { type: 'reply.started'; conversationId: string | null }
  | { type: 'reply.working'; step: number }
  | { type: 'reply.completed'; conversationId: string | null; runId: string; answer: string }
  | { type: 'reply.failed'; code: string; message: string };

/**
 * @param token - The visitor's raw token.
 * @returns Its sha256 as hex, the form stored on a conversation.
 */
export function hashVisitor(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

/** The feedback source a website visitor's thumb is stored under. */
const VISITOR_FEEDBACK_SOURCE = 'end_user';

/** Run statuses whose output the widget showed as an answer. */
const ANSWERED = new Set(['succeeded', 'max_steps']);

/** Runs an agent for a website visitor, reads back that visitor's conversation, and records their feedback. */
export class EmbedPublicService {
  constructor(
    private readonly runner = new AgentRunner(),
    private readonly runs = new AgentRunsRepository(),
    private readonly embeds = new EmbedRepository(),
    private readonly feedbackRepo = new FeedbackRepository(),
  ) {}

  /**
   * Runs the embed's agent on one visitor message. Model calls go through the gateway under
   * the embed's virtual key, so that key's budget (the daily cap) applies.
   *
   * @param embed - The embed `embedCors` loaded.
   * @param visitorToken - The visitor's raw token.
   * @param input - The message and, to continue, a conversation id.
   * @param emit - Receives the widget events; must not throw.
   * @throws {AppError} 503 `EMBED_UNAVAILABLE` when the embed's key is missing or revoked, or
   *   its daily budget was deleted; 402 `BUDGET_EXCEEDED` when today's cap is spent. Any other
   *   refusal before the run starts keeps its code and status, with the visitor message.
   * @throws {NotFoundError} The conversation is not this visitor's (thrown before any event).
   */
  async reply(
    embed: PublicEmbed,
    visitorToken: string,
    input: { message: string; conversationId?: string },
    emit: (e: WidgetEvent) => void,
  ): Promise<void> {
    const key = embed.virtualKey;
    const budget = key && !key.revokedAt ? await this.embeds.dayBudget(key.id) : null;
    // No key, or no daily cap on it: the widget must not run uncapped.
    if (!key || key.revokedAt || !budget) {
      throw new AppError('This widget is not available right now.', 503, 'EMBED_UNAVAILABLE');
    }
    // Checked before the run, so a spent cap refuses without writing a conversation or a run.
    // A period that has ended counts as empty; the gateway resets it on the next call.
    if ((budget.resetsAt === null || budget.resetsAt.getTime() > Date.now()) && budget.spendUsd.gte(budget.limitUsd)) {
      throw new AppError(visitorMessageFor('BUDGET_EXCEEDED'), 402, 'BUDGET_EXCEEDED');
    }
    const gateway: GatewayCallContext = {
      teamId: embed.teamId,
      virtualKeyId: key.id,
      allowedModels: key.allowedModels.length > 0 ? key.allowedModels : null,
      allowedProviders: key.allowedProviders.length > 0 ? key.allowedProviders : null,
      maxRpm: key.maxRpm,
      maxTpm: key.maxTpm,
      cacheTtlSeconds: key.cacheTtlSeconds,
      // The widget is an allowed origin for free models: this key is the embed's own, held by
      // the server. The same key sent over HTTP builds a context without this field.
      freeModelOrigin: 'widget',
    };
    let started = false;
    const onEvent = (e: AgentRunEvent): void => {
      const out = toWidgetEvent(e);
      if (out) {
        started = true;
        emit(out);
      }
    };
    try {
      await this.runner.run(
        embed.teamId,
        embed.agentId,
        { message: input.message, ...(input.conversationId ? { conversationId: input.conversationId } : { newConversation: true }) },
        { source: 'widget', gateway, createdBy: null, visitorHash: hashVisitor(visitorToken), onEvent },
      );
    } catch (err) {
      if (started) {
        emit({ type: 'reply.failed', code: 'INTERNAL_ERROR', message: visitorMessageFor('INTERNAL_ERROR') });
        return;
      }
      // The widget acts on a 404 for its conversation (it starts a new one), so that one
      // passes through. Any other refusal names internals (a tool, a prompt variable, a
      // model), so the visitor gets the fixed message with the code and status kept.
      if (err instanceof NotFoundError) throw err;
      if (err instanceof AppError) throw new AppError(visitorMessageFor(err.code), err.statusCode, err.code);
      throw new AppError(visitorMessageFor('INTERNAL_ERROR'), 500, 'INTERNAL_ERROR');
    }
  }

  /**
   * @param embed - The embed `embedCors` loaded.
   * @param visitorToken - The visitor's raw token.
   * @param conversationId - The conversation to read.
   * @returns The visitor's turns and the agent's answers, oldest first. Runs that produced no
   *   answer are left out.
   * @throws {NotFoundError} The conversation does not exist, is deleted, or is not this visitor's.
   */
  async conversation(embed: PublicEmbed, visitorToken: string, conversationId: string): Promise<WidgetTurn[]> {
    const conv = await this.runs.findConversation(embed.teamId, embed.agentId, conversationId);
    if (!conv || conv.visitorHash !== hashVisitor(visitorToken)) throw new NotFoundError('Conversation not found.');
    const runs = await this.runs.runsOfConversation(conv.id);
    const traceIds = runs.map((r) => r.traceId).filter((t): t is string => t !== null);
    const ratings = await this.feedbackRepo.ratingsForTraces(embed.teamId, traceIds, VISITOR_FEEDBACK_SOURCE);
    const turns: WidgetTurn[] = [];
    for (const run of runs) {
      const message = (run.input as { message?: string } | null)?.message;
      if (!message || !run.output || !ANSWERED.has(run.status)) continue;
      const rating = run.traceId ? (ratings.get(run.traceId) ?? null) : null;
      turns.push({ role: 'user', content: message }, { role: 'assistant', content: run.output, runId: run.id, rating });
    }
    return turns;
  }

  /**
   * Records a visitor's thumb, and optionally a comment, on one answer. It is stored as
   * `end_user` feedback on the answer's trace, one row per answer: a second call changes the
   * thumb and, when `comment` is sent, the comment.
   *
   * @param embed - The embed `embedCors` loaded.
   * @param visitorToken - The visitor's raw token.
   * @param dto - The answer's run id, the thumb and the optional comment.
   * @returns What is stored now.
   * @throws {NotFoundError} The run is not an answer this visitor got from this widget.
   */
  async feedback(
    embed: PublicEmbed,
    visitorToken: string,
    dto: WidgetFeedbackDto,
  ): Promise<{ runId: string; rating: number; comment: string | null }> {
    const run = await this.runs.findRun(embed.teamId, embed.agentId, dto.runId);
    const conv = run?.source === 'widget' && run.conversationId ? await this.runs.findConversation(embed.teamId, embed.agentId, run.conversationId) : null;
    if (!run || !run.traceId || !ANSWERED.has(run.status) || !conv || conv.visitorHash !== hashVisitor(visitorToken)) {
      throw new NotFoundError('Answer not found.');
    }
    const trace = await this.feedbackRepo.findTraceForTeam(embed.teamId, run.traceId);
    if (!trace) throw new NotFoundError('Answer not found.');
    const row = await this.feedbackRepo.upsertForTraceAndSource(embed.teamId, trace.id, VISITOR_FEEDBACK_SOURCE, {
      rating: dto.rating,
      ...(dto.comment !== undefined ? { comment: dto.comment } : {}),
    });
    return { runId: run.id, rating: dto.rating, comment: row.comment };
  }
}

/** Keeps only what a visitor may see of a run event. */
function toWidgetEvent(e: AgentRunEvent): WidgetEvent | null {
  switch (e.type) {
    case 'run.started':
      return { type: 'reply.started', conversationId: e.conversationId };
    case 'step.llm':
    case 'step.tool':
      return { type: 'reply.working', step: e.step };
    case 'run.completed':
      return e.run.output
        ? { type: 'reply.completed', conversationId: e.run.conversationId, runId: e.run.id, answer: e.run.output }
        : { type: 'reply.failed', code: 'NO_ANSWER', message: visitorMessageFor('NO_ANSWER') };
    case 'run.failed':
      return { type: 'reply.failed', code: e.error.code, message: visitorMessageFor(e.error.code) };
  }
}
