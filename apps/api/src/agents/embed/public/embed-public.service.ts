import { createHash } from 'node:crypto';
import { AppError, NotFoundError } from '../../../shared/errors';
import { EmbedRepository } from '../embed.repository';
import type { GatewayCallContext } from '../../../gateway/completions/completions.types';
import { AgentRunner } from '../../runs/agent-runner';
import { AgentRunsRepository } from '../../runs/agent-runs.repository';
import type { AgentRunEvent } from '../../runs/agent-runs.types';
import type { LiveChatEvent, LiveChatMode } from '../../../live-chat/live-chat.types';
import { conversationChannel, publish, subscribeReady, teamChannel } from '../../../live-chat/events/live-chat-bus';
import { markVisitorOnline } from '../../../live-chat/events/visitor-presence';
import { acquireWidgetStream, openWidgetStreams } from '../../../live-chat/events/widget-stream';
import { HandoversService, type VisitorLiveLine } from '../../../live-chat/handovers/handovers.service';
import { FALLBACK_MEMBER_NAME } from '../../../live-chat/member-name';
import type { PublicEmbed } from '../embed.repository';
import { FeedbackRepository } from '../../../traces/feedback/feedback.repository';
import {
  visitorMessageFor,
  type WidgetConversationDto,
  type WidgetFeedbackDto,
  type WidgetStreamEvent,
  type WidgetTurn,
} from './embed-public.types';

/** Events the widget receives. Nothing else from the run leaves the server. */
export type WidgetEvent =
  | { type: 'reply.started'; conversationId: string | null }
  | { type: 'reply.working'; step: number }
  /** `mode` is the conversation's live chat mode after the reply: `waiting` once a teammate was asked for. */
  | { type: 'reply.completed'; conversationId: string | null; runId: string; answer: string; mode: LiveChatMode }
  /**
   * `mode` is the conversation's live chat mode once the run ended, as on `reply.completed`: a run
   * can fail after `request_human` put the chat in `waiting`. Absent only when the runner itself
   * threw after starting, so no mode was read.
   */
  | { type: 'reply.failed'; code: string; message: string; mode?: LiveChatMode };

/** Where the widget events stream writes. Both must not throw. */
export interface WidgetStreamSink {
  emit(e: WidgetStreamEvent): void;
  /** Ends the response; called once the mode is back to `agent`. */
  end(): void;
}

/** An open widget events stream, as the controller drives it. */
export interface WidgetStreamHandle {
  /** Refreshes the visitor's online marker; call on every ping. */
  heartbeat(): void;
  /** Unsubscribes and frees the stream's slots; idempotent. Call when the client leaves. */
  close(): void;
}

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
    private readonly handovers = new HandoversService(),
  ) {}

  /**
   * The live chat mode of a conversation the visitor continues, read before the rate limit so a
   * live chat message is counted against the live limit instead of the agent's.
   *
   * @param embed - The embed `embedCors` loaded.
   * @param visitorToken - The visitor's raw token.
   * @param conversationId - The conversation the message continues.
   * @returns Its mode, or null when it is not this visitor's (the run path then answers 404).
   */
  async liveMode(embed: PublicEmbed, visitorToken: string, conversationId: string): Promise<LiveChatMode | null> {
    const conv = await this.runs.findConversation(embed.teamId, embed.agentId, conversationId);
    if (!conv || conv.visitorHash !== hashVisitor(visitorToken)) return null;
    return conv.mode;
  }

  /**
   * Stores a visitor's message in a `waiting` or `human` conversation: no run, no model call, so
   * neither the daily cap nor the agent's message limit applies.
   *
   * @param embed - The embed `embedCors` loaded.
   * @param conversationId - A conversation {@link liveMode} found to be the visitor's.
   * @param content - The validated message.
   * @returns The stored message's id, or null when the chat went back to the agent meanwhile
   *   (nothing stored; the caller runs the agent).
   */
  async liveMessage(embed: PublicEmbed, conversationId: string, content: string): Promise<{ id: string } | null> {
    return this.handovers.visitorMessage(embed.teamId, conversationId, content);
  }

  /**
   * Opens the visitor's live events stream on one conversation: subscribes to its channel (and
   * waits for Redis to confirm), reads the current state, and emits its `mode` first. Events
   * published meanwhile are held: their messages follow in order, and the newest held `mode` is
   * sent too when it differs from the state read, since it may have been published after that
   * read. The visitor's own messages and `no_one_available` events are never sent. A `mode` of
   * `agent`, first or later, is sent and then the stream ends; the visitor is marked online only
   * when the stream stays open. Such a stream also tells the team's dashboards
   * `visitor { online: true }`, and `visitor { online: false, since }` when it closes (the client
   * left or the chat went back to the agent) and no other stream of this visitor on the
   * conversation is open in this process.
   *
   * @param embed - The embed `embedCors` loaded.
   * @param visitorToken - The visitor's raw token.
   * @param conversationId - The conversation to watch.
   * @param ipKey - The client's limit key (`limitKeyForIp`).
   * @param sink - Where events go.
   * @returns The handle to refresh the marker and to close on disconnect.
   * @throws {NotFoundError} The conversation does not exist, is deleted, or is not this visitor's.
   * @throws {AppError} 429 `EMBED_STREAM_LIMIT` when this visitor has 3 streams open on the
   *   conversation, or this IP 30 on the embed.
   */
  async openEvents(
    embed: PublicEmbed,
    visitorToken: string,
    conversationId: string,
    ipKey: string,
    sink: WidgetStreamSink,
  ): Promise<WidgetStreamHandle> {
    const visitorHash = hashVisitor(visitorToken);
    const conv = await this.runs.findConversation(embed.teamId, embed.agentId, conversationId);
    if (!conv || conv.visitorHash !== visitorHash) throw new NotFoundError('Conversation not found.');
    const streamKey = `${visitorHash}:${conv.id}`;
    const release = acquireWidgetStream(streamKey, `${embed.id}:${ipKey}`);
    if (!release) throw new AppError('Too many open chat windows. Close one and try again.', 429, 'EMBED_STREAM_LIMIT');

    let ready = false;
    let closed = false;
    /** Set once the dashboards were told the visitor is here; they are told again when this stream closes. */
    let announced = false;
    const held: LiveChatEvent[] = [];
    let unsubscribe = (): void => undefined;
    const close = (): void => {
      if (closed) return;
      closed = true;
      unsubscribe();
      release();
      // Offline once the last of this visitor's windows on the conversation closes, whether the
      // client left or the chat went back to the agent. Counted per process, as the caps are.
      if (announced && openWidgetStreams(streamKey) === 0) {
        void publish(teamChannel(embed.teamId), { type: 'visitor', conversationId: conv.id, online: false, since: new Date().toISOString() });
      }
    };
    const forward = (e: LiveChatEvent): void => {
      if (closed) return;
      if (e.type === 'mode') {
        sink.emit({ type: 'mode', mode: e.mode, ...(e.member ? { member: e.member } : {}) });
        if (e.mode === 'agent') {
          close();
          sink.end();
        }
      } else if (e.type === 'message' && e.kind !== 'visitor' && e.event !== 'no_one_available') {
        const { type: _type, conversationId: _cid, ...rest } = e;
        sink.emit({ type: 'message', ...rest });
      }
    };

    let state: Awaited<ReturnType<HandoversService['liveState']>>;
    try {
      unsubscribe = await subscribeReady(conversationChannel(conv.id), (e) => (ready ? forward(e) : held.push(e)));
      state = await this.handovers.liveState(conv.id);
    } catch (err) {
      close();
      throw err;
    }
    ready = true;
    const first: LiveChatEvent = { type: 'mode', mode: state?.mode ?? 'agent', ...(state?.member ? { member: state.member } : {}) };
    forward(first);
    if (!closed) {
      void markVisitorOnline(conv.id);
      announced = true;
      void publish(teamChannel(embed.teamId), { type: 'visitor', conversationId: conv.id, online: true, since: null });
    }
    const newestMode = held.filter((e) => e.type === 'mode').pop();
    for (const e of held) {
      if (e.type !== 'mode') forward(e);
      else if (e === newestMode && !sameMode(e, first)) forward(e);
    }
    return { heartbeat: () => void markVisitorOnline(conv.id), close };
  }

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
   * @returns The live chat mode, the teammate in the chat, and the turns: the visitor's run
   *   messages and the agent's answers merged by time with the live chat lines, oldest first.
   *   A run's message is placed at its start and its answer at its end. Runs that produced no
   *   answer, and `no_one_available` events, are left out.
   * @throws {NotFoundError} The conversation does not exist, is deleted, or is not this visitor's.
   */
  async conversation(embed: PublicEmbed, visitorToken: string, conversationId: string): Promise<WidgetConversationDto> {
    const conv = await this.runs.findConversation(embed.teamId, embed.agentId, conversationId);
    if (!conv || conv.visitorHash !== hashVisitor(visitorToken)) throw new NotFoundError('Conversation not found.');
    const [runs, live] = await Promise.all([this.runs.runsOfConversation(conv.id), this.handovers.visitorView(conv.id)]);
    const traceIds = runs.map((r) => r.traceId).filter((t): t is string => t !== null);
    const ratings = await this.feedbackRepo.ratingsForTraces(embed.teamId, traceIds, VISITOR_FEEDBACK_SOURCE);
    const timed: Array<{ at: number; turn: WidgetTurn }> = [];
    for (const run of runs) {
      const message = (run.input as { message?: string } | null)?.message;
      if (!message || !run.output || !ANSWERED.has(run.status)) continue;
      const rating = run.traceId ? (ratings.get(run.traceId) ?? null) : null;
      timed.push(
        { at: run.startedAt.getTime(), turn: { role: 'user', content: message } },
        { at: (run.endedAt ?? run.startedAt).getTime(), turn: { role: 'assistant', content: run.output, runId: run.id, rating } },
      );
    }
    for (const line of live.lines) timed.push({ at: line.createdAt.getTime(), turn: liveTurn(line) });
    // Array sort is stable: on equal times runs stay before live lines, and each keeps its order.
    timed.sort((a, b) => a.at - b.at);
    return { mode: live.mode, member: live.member, waitingSince: live.waitingSince?.toISOString() ?? null, messages: timed.map((t) => t.turn) };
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
        ? {
            type: 'reply.completed',
            conversationId: e.run.conversationId,
            runId: e.run.id,
            answer: e.run.output,
            // Widget runs always have a conversation; `agent` covers the impossible null.
            mode: e.conversationMode ?? 'agent',
          }
        : { type: 'reply.failed', code: 'NO_ANSWER', message: visitorMessageFor('NO_ANSWER'), mode: e.conversationMode ?? 'agent' };
    case 'run.failed':
      return { type: 'reply.failed', code: e.error.code, message: visitorMessageFor(e.error.code), mode: e.conversationMode ?? 'agent' };
  }
}

/** A stored live chat line as a widget turn. */
function liveTurn(line: VisitorLiveLine): WidgetTurn {
  switch (line.kind) {
    case 'visitor':
      return { role: 'user', content: line.content, id: line.id };
    case 'member':
      return { role: 'member', content: line.content, name: line.memberName ?? FALLBACK_MEMBER_NAME, id: line.id };
    case 'event':
      return { role: 'event', content: line.content, id: line.id };
  }
}

/** Whether two `mode` events say the same thing to the widget (mode and teammate). */
function sameMode(a: Extract<LiveChatEvent, { type: 'mode' }>, b: Extract<LiveChatEvent, { type: 'mode' }>): boolean {
  return a.mode === b.mode && a.member?.firstName === b.member?.firstName;
}
