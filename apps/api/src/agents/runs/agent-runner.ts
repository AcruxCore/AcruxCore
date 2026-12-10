import { randomUUID } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import { GatewayService } from '../../gateway/completions/gateway.service';
import { GatewayRepository } from '../../gateway/completions/gateway.repository';
import { ConnectionsRepository } from '../../gateway/connections/connections.repository';
import { ModelsRepository } from '../../gateway/models/models.repository';
import { assertFreeModelAllowed } from '../../free-plan/free-model-guard';
import { FreePlanRepository } from '../../free-plan/free-plan.repository';
import { FreePlanService } from '../../free-plan/free-plan.service';
import { notifyAnswerThresholds } from '../../free-plan/notify-answer-thresholds';
import type { GatewayCallContext } from '../../gateway/completions/completions.types';
import type { ChatMessage, ToolCall, ToolDefinition } from '../../gateway/providers/types';
// Concrete files, not barrels: this module runs in apps/worker (agent eval cells), whose
// dependency graph must stay Express-free.
import { AliasesService } from '../../prompts/aliases/aliases.service';
import { ToolExecuteService } from '../../tools/execute/execute.service';
import { SpansRepository } from '../../traces/spans/spans.repository';
import { TraceSettingsRepository } from '../../traces/settings/settings.repository';
import { shouldCapture } from '../../traces/settings/should-capture';
import { KnowledgeService } from '../../knowledge/knowledge.service';
import { TablesService } from '../../knowledge/tables/tables.service';
import type { KbSearchResult, QuerySettings } from '../../knowledge/knowledge.types';
import { AppError, ForbiddenError, NotFoundError } from '../../shared/errors';
import { AgentsRepository } from '../agents.repository';
import { assertNoReservedToolClash, assertNoToolNameClash } from '../agents.service';
import { LeadsService } from '../leads/leads.service';
import { leadToolDefinition } from '../leads/lead-tool-definition';
import { LEAD_TOOL_NAME, parseLeadSettings, type LeadCallContext, type LeadSettings } from '../leads/leads.types';
import { resolveAgentTools, type AgentBoundTool } from '../agent-tools';
import { HandoversService, type HumanRequestContext, type HumanRequestResult } from '../../live-chat/handovers/handovers.service';
import { REQUEST_HUMAN_TOOL_NAME, requestHumanToolDefinition } from '../../live-chat/handovers/request-human-tool';
import type { LiveChatMode } from '../../live-chat/live-chat.types';
import { kbToolName, tableToolName } from '../kb-tool-name';
import type { AgentWithRelations } from '../agents.types';
import { AgentRunsRepository } from './agent-runs.repository';
import { isTeamLine, TEAM_LINES_NOTE } from '../../live-chat/team-lines';
import { buildRunMessages, capConversationHistory, capToolResult, MAX_CONVERSATION_HISTORY_BYTES, stripNul } from './history';
import { sliceWhole } from '../../shared/validation';
import {
  AGENT_RUN_DEADLINE_MS,
  MAX_TOOL_CALLS_PER_STEP,
  MAX_TOOL_RESULT_CHARS,
  PREVIEW_CHARS,
  isToolError,
  toRunDto,
  type AgentRunDto,
  type AgentRunEvent,
  type AgentRunInput,
  type AgentRunOptions,
} from './agent-runs.types';

/** A tool the model may call in this run, and how to execute it. */
type RunTool =
  | { kind: 'kb'; definition: ToolDefinition; knowledgeBaseId: string; kbName: string; settings: QuerySettings }
  | { kind: 'sql'; definition: ToolDefinition; knowledgeBaseId: string; kbName: string }
  | { kind: 'http'; definition: ToolDefinition; bound: AgentBoundTool }
  | { kind: 'lead'; definition: ToolDefinition; settings: LeadSettings }
  | { kind: 'human'; definition: ToolDefinition };

/** What the SQL tool hands the model. */
type SqlToolResult = { columns: unknown[]; rows: unknown[][]; rowCount: number; truncated: boolean };

/**
 * Drops trailing rows until the serialized result fits `MAX_TOOL_RESULT_CHARS`, so the
 * runner's character cap never cuts the JSON mid-structure. `rowCount` keeps the total.
 */
function fitSqlResult(result: SqlToolResult): SqlToolResult {
  const fits = (n: number) => JSON.stringify({ ...result, rows: result.rows.slice(0, n) }).length <= MAX_TOOL_RESULT_CHARS;
  if (fits(result.rows.length)) return result;
  let lo = 0;
  let hi = result.rows.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (fits(mid)) lo = mid;
    else hi = mid - 1;
  }
  return { ...result, rows: result.rows.slice(0, lo), truncated: true };
}

/** The model-facing definition of a tables base's `query_<name>` tool. */
function sqlToolDefinition(name: string, baseDescription: string, schema: string): ToolDefinition {
  const description = [baseDescription.trim(), schema].filter(Boolean).join('\n\n');
  return {
    type: 'function',
    function: {
      name,
      description: `${description}\nWrite one read-only SQL SELECT (DuckDB dialect). At most 200 rows come back.`,
      parameters: {
        type: 'object',
        properties: { sql: { type: 'string', description: 'One SELECT statement over the tables above.' } },
        required: ['sql'],
      },
    },
  };
}

/** A kept hit as the model sees it. */
interface KbToolHit {
  filename: string;
  /** The page's URL, for a passage from a website page, so the answer can link it. */
  url?: string;
  content: string;
  score: number;
  rerankScore?: number;
  decision?: number;
}

/** The tool result when the decider dropped every candidate. */
const NO_RELEVANT_PASSAGE =
  'No relevant passage was found for this query. Try different words, or tell the user you could not find it.';

/** Everything resolved before the run row exists. */
interface Prepared {
  agent: AgentWithRelations;
  model: string;
  messages: ChatMessage[];
  appendedFrom: number;
  tools: Map<string, RunTool>;
  promptVersionId: string;
  conversationId: string | null;
  /** The variables the caller sent (without the `message` copy the render adds). */
  callerVariables: Record<string, unknown>;
  /** The run's model is a managed (free plan) one: it counts toward the monthly answers. */
  freeModel: boolean;
  /** The user turns the model sees (history and the current message), for `capture_lead`'s check. */
  visitorMessages: string[];
}

/** The text of a message, whether its content is a string or an array of parts. */
function messageText(m: ChatMessage): string {
  if (typeof m.content === 'string') return m.content;
  if (Array.isArray(m.content)) {
    return (m.content as Array<{ type?: string; text?: unknown }>)
      .map((p) => (p.type === 'text' && typeof p.text === 'string' ? p.text : ''))
      .join(' ');
  }
  return '';
}

/** Most steps a run on a managed model takes, whatever the agent's own `maxSteps` says. */
const FREE_MODEL_MAX_STEPS = 8;

/** Thrown inside the loop when the run's deadline passes. */
class RunTimeoutError extends AppError {
  constructor(ms: number) {
    super(`The agent run passed its ${Math.round(ms / 1000)} second limit.`, 504, 'AGENT_RUN_TIMEOUT');
  }
}

/**
 * Runs an agent's tool loop on the server: render the prompt, call the model through the
 * gateway, execute the tools it asks for, feed the results back, repeat until it answers
 * or `maxSteps` model calls have been made. One run is one trace: an `agent` root span,
 * the gateway's `llm` spans under it, and each tool's spans under the model call that
 * asked for it.
 *
 * Express-free: the API's run route and the worker's agent eval cells share it.
 */
export class AgentRunner {
  constructor(
    private readonly agents = new AgentsRepository(),
    private readonly runs = new AgentRunsRepository(),
    private readonly gateway = new GatewayService(new GatewayRepository(), new ConnectionsRepository()),
    private readonly aliases = new AliasesService(),
    private readonly toolExec = new ToolExecuteService(),
    private readonly spans = new SpansRepository(),
    private readonly knowledge = new KnowledgeService(),
    private readonly traceSettings = new TraceSettingsRepository(),
    private readonly tables = new TablesService(),
    private readonly models = new ModelsRepository(),
    private readonly freePlan = new FreePlanService(new FreePlanRepository()),
    private readonly leads = new LeadsService(),
    private readonly handovers = new HandoversService(),
  ) {}

  /**
   * @param teamId - Isolation boundary.
   * @param agentRef - Agent id or exact name.
   * @param input - The user turn, prompt variables and conversation choice.
   * @param opts - Source, gateway scope, event callback and deadline.
   * @returns The finished run. A run that fails after it started (a provider error, the
   *   deadline) resolves with `status: 'failed'`; it does not throw.
   * @throws {NotFoundError} The agent or the conversation is not this team's.
   * @throws {AppError} Before any run exists: 400 `AGENT_NO_MODEL`, 400
   *   `MISSING_VARIABLES`, 422 `AGENT_CLIENT_TOOL_UNSUPPORTED`, 422
   *   `AGENT_TOOL_UNRESOLVED`, 409 `AGENT_TOOL_NAME_CLASH`, 403 `MODEL_NOT_ALLOWED`, 403
   *   `FREE_MODEL_NOT_ALLOWED` (a free model, and `opts.gateway` carries no free-model origin), 429
   *   `FREE_PLAN_ANSWER_LIMIT` (a free model, and the team used its answers this month), 409
   *   `HANDOVER_ACTIVE` (a run that is not the widget's continues a conversation a teammate
   *   has or is about to take).
   */
  async run(teamId: string, agentRef: string, input: AgentRunInput, opts: AgentRunOptions): Promise<AgentRunDto> {
    const started = Date.now();
    const deadlineMs = opts.deadlineMs ?? AGENT_RUN_DEADLINE_MS;
    const prep = await this.prepare(teamId, agentRef, input, opts);
    const { agent } = prep;

    // The same rule as the gateway's own spans: the team setting, unless the call overrides it.
    const capture = shouldCapture((await this.traceSettings.get(teamId))?.capturePayloads ?? true, opts.gateway?.capturePayloads);
    const traceId = randomUUID();
    const agentSpanRef = randomUUID();
    const startedAt = new Date(started);
    await this.spans.createTrace({
      id: traceId,
      teamId,
      sessionId: prep.conversationId,
      name: agent.name,
      nameIsDerived: false,
      startedAt,
      tags: ['agent'],
      metadata: { agentId: agent.id, source: opts.source },
    });
    await this.spans.appendSpan({
      teamId,
      traceId,
      spanRef: agentSpanRef,
      kind: 'agent',
      name: agent.name,
      startedAt,
      promptVersionId: prep.promptVersionId,
    });
    const row = await this.runs.createRun({
      teamId,
      agentId: agent.id,
      conversationId: prep.conversationId,
      source: opts.source,
      input: { message: input.message ?? null, variables: input.variables ?? {} } as Prisma.InputJsonValue,
      traceId,
      promptVersionId: prep.promptVersionId,
      model: prep.model,
      freeModel: prep.freeModel,
      createdBy: opts.createdBy ?? null,
      startedAt,
    });
    const emit = (e: AgentRunEvent): void => {
      try {
        opts.onEvent?.(e);
      } catch {
        // A listener (a closed stream) must never break the run.
      }
    };
    emit({ type: 'run.started', runId: row.id, traceId, conversationId: prep.conversationId });
    const leadCtx: LeadCallContext = {
      teamId,
      agentId: agent.id,
      agentName: agent.name,
      runId: row.id,
      traceId,
      conversationId: prep.conversationId,
      source: opts.source,
      visitorMessages: prep.visitorMessages,
    };
    // Only when the tool is offered, which needs a conversation.
    const humanCtx: HumanRequestContext | null =
      prep.tools.has(REQUEST_HUMAN_TOOL_NAME) && prep.conversationId
        ? {
            teamId,
            agentId: agent.id,
            agentName: agent.name,
            conversationId: prep.conversationId,
            runId: row.id,
            leadCapture: agent.leadCapture,
            leadContact: parseLeadSettings(agent.leadSettings).contact,
            visitorMessage: input.message ?? null,
          }
        : null;

    const messages = prep.messages;
    const toolDefs = [...prep.tools.values()].map((t) => t.definition);
    let status: 'succeeded' | 'max_steps' | 'failed' = 'max_steps';
    let output: string | null = null;
    let steps = 0;
    let error: { code: string; message: string } | null = null;
    const maxSteps = prep.freeModel ? Math.min(agent.maxSteps, FREE_MODEL_MAX_STEPS) : agent.maxSteps;

    try {
      while (steps < maxSteps) {
        const remaining = deadlineMs - (Date.now() - started);
        if (remaining <= 0) throw new RunTimeoutError(deadlineMs);
        steps += 1;
        const ctx: GatewayCallContext = {
          ...opts.gateway,
          teamId,
          traceId,
          parentSpanRef: agentSpanRef,
          sessionId: prep.conversationId ?? undefined,
          spanName: `${agent.name} · step ${steps}`,
          chainDeadlineMs: remaining,
        };
        const result = await withDeadline(
          this.gateway.complete(ctx, {
            model: prep.model,
            messages: [...messages],
            ...(toolDefs.length ? { tools: toolDefs } : {}),
            prompt_version_id: prep.promptVersionId,
          } as Parameters<GatewayService['complete']>[1]),
          remaining,
          deadlineMs,
        );
        const reply = result.body.choices[0]?.message;
        // Postgres stores no NUL character in text or jsonb; one would fail the run's final write.
        const content = typeof reply?.content === 'string' && reply.content !== '' ? stripNul(reply.content) : null;
        const calls: ToolCall[] = reply?.tool_calls ?? [];
        emit({ type: 'step.llm', step: steps, content, toolCalls: calls.map((c) => ({ name: c.function.name, arguments: c.function.arguments })) });

        if (calls.length === 0) {
          messages.push({ role: 'assistant', content: content ?? '' });
          output = content ?? '';
          status = 'succeeded';
          break;
        }
        if (steps >= maxSteps) {
          // The model still wants tools but no step is left. The unanswered calls are not
          // stored: a later turn would replay a half tool round, which providers refuse.
          if (content) messages.push({ role: 'assistant', content });
          output = content ?? '';
          status = 'max_steps';
          break;
        }

        messages.push({ role: 'assistant', content, tool_calls: calls.map(({ index: _index, ...c }) => c) });
        for (const [i, call] of calls.entries()) {
          // Every call gets an answer (providers refuse a tool round with one missing), but
          // past the cap the answer is an error, not a run: one model reply, or text injected
          // into it, could otherwise ask for hundreds of calls in a single step.
          let raw: string;
          if (i >= MAX_TOOL_CALLS_PER_STEP) {
            raw = JSON.stringify({
              error: `Not run: at most ${MAX_TOOL_CALLS_PER_STEP} tool calls run per step. Ask for the rest in the next step.`,
            });
          } else {
            // The run deadline covers tool calls too, not just the model calls.
            const left = deadlineMs - (Date.now() - started);
            if (left <= 0) throw new RunTimeoutError(deadlineMs);
            raw = await withDeadline(
              this.executeTool(teamId, opts.gateway, prep.tools, call, traceId, result.spanRef ?? agentSpanRef, capture, leadCtx, humanCtx, input.message),
              left,
              deadlineMs,
            );
          }
          const toolContent = capToolResult(stripNul(raw), MAX_TOOL_RESULT_CHARS);
          messages.push({ role: 'tool', tool_call_id: call.id, content: toolContent });
          emit({ type: 'step.tool', step: steps, name: call.function.name, ok: !isToolError(toolContent), preview: sliceWhole(toolContent, PREVIEW_CHARS) });
        }
      }
    } catch (err) {
      status = 'failed';
      const timedOut = err instanceof RunTimeoutError || Date.now() - started >= deadlineMs;
      error = timedOut
        ? { code: 'AGENT_RUN_TIMEOUT', message: new RunTimeoutError(deadlineMs).message }
        : {
            code: err instanceof AppError ? err.code : 'INTERNAL_ERROR',
            message: err instanceof Error ? err.message : String(err),
          };
    }

    return this.finish(teamId, row.id, prep, traceId, agentSpanRef, startedAt, capture, {
      status,
      output,
      steps,
      error,
      appended: messages.slice(prep.appendedFrom),
      emit,
      message: input.message ?? null,
    });
  }

  /** Every check that can refuse the run, before anything is written. */
  private async prepare(teamId: string, agentRef: string, input: AgentRunInput, opts: AgentRunOptions): Promise<Prepared> {
    const agent = await this.agents.findByRef(teamId, agentRef);
    if (!agent) throw new NotFoundError('Agent not found.');

    let conversationId: string | null = null;
    let history: ChatMessage[] = input.history ?? [];
    if (input.conversationId) {
      const conv = await this.runs.findConversation(teamId, agent.id, input.conversationId);
      // A widget visitor may continue only a conversation their own token started.
      if (!conv || (opts.visitorHash !== undefined && conv.visitorHash !== opts.visitorHash)) {
        throw new NotFoundError('Conversation not found.');
      }
      // Nothing may make the agent answer over a teammate. The widget's own messages in these
      // modes are routed to the teammate before any run starts.
      if (conv.mode !== 'agent' && opts.source !== 'widget') {
        throw new AppError('A teammate is handling this conversation.', 409, 'HANDOVER_ACTIVE');
      }
      conversationId = conv.id;
      history = capConversationHistory(await this.runs.historyFor(conv.id, MAX_CONVERSATION_HISTORY_BYTES), MAX_CONVERSATION_HISTORY_BYTES);
    }

    const variables = { ...(input.variables ?? {}) };
    if (input.message !== undefined && variables['message'] === undefined) variables['message'] = input.message;
    const rendered = await this.aliases.resolveAndRender(teamId, agent.prompt.name, agent.promptAlias, variables);

    const model = agent.model?.publicName ?? rendered.model;
    if (!model) {
      throw new AppError(
        'This agent has no model: pick one on the agent, or bind a default model to the prompt version.',
        400,
        'AGENT_NO_MODEL',
      );
    }
    const allowed = opts.gateway.allowedModels;
    if (allowed && allowed.length > 0 && !allowed.includes(model)) {
      throw new ForbiddenError('MODEL_NOT_ALLOWED', `Model '${model}' is not allowed for this key.`);
    }
    // The gateway refuses a free model without an origin anyway; checking here makes the refusal
    // a 403 before any run, trace or conversation is written, as for MODEL_NOT_ALLOWED above.
    const registered = await this.models.findByPublicName(teamId, model);
    if (registered) assertFreeModelAllowed(opts.gateway, registered);
    const freeModel = registered?.managed === true;
    // After the origin check, so a caller who may not use free models learns that, not the count.
    if (freeModel) await this.freePlan.assertAnswerAvailable(teamId);

    let bound: AgentBoundTool[];
    try {
      bound = await resolveAgentTools(teamId, agent.promptId, agent.promptAlias);
    } catch (err) {
      throw new AppError(
        `A tool bound to this agent's prompt no longer resolves: ${err instanceof Error ? err.message : String(err)}`,
        422,
        'AGENT_TOOL_UNRESOLVED',
      );
    }
    const client = bound.filter((t) => t.executorType === 'client').map((t) => t.function.name);
    if (client.length) {
      throw new AppError(
        `${client.join(', ')} run${client.length === 1 ? 's' : ''} in your own code, so this agent cannot call ${client.length === 1 ? 'it' : 'them'} on the server. Remove ${client.length === 1 ? 'it' : 'them'} from the prompt, or give ${client.length === 1 ? 'it' : 'them'} an HTTP executor.`,
        422,
        'AGENT_CLIENT_TOOL_UNSUPPORTED',
      );
    }
    const kbs = agent.knowledgeBases.filter((k) => k.knowledgeBase.deletedAt === null);
    assertNoToolNameClash(kbs.map((k) => k.knowledgeBase), bound.map((t) => t.function.name));

    const tools = new Map<string, RunTool>();
    for (const t of bound) {
      tools.set(t.function.name, { kind: 'http', bound: t, definition: { type: 'function', function: t.function } });
    }
    for (const k of kbs) {
      if (k.knowledgeBase.kind === 'tables') {
        const name = tableToolName(k.knowledgeBase.name);
        // Built once per run from the stored sample rows; a failure here fails the run at prepare.
        const schema = await this.tables.describeForTool(teamId, k.knowledgeBaseId);
        tools.set(name, {
          kind: 'sql',
          knowledgeBaseId: k.knowledgeBaseId,
          kbName: k.knowledgeBase.name,
          definition: sqlToolDefinition(name, k.knowledgeBase.description, schema),
        });
        continue;
      }
      const name = kbToolName(k.knowledgeBase.name);
      tools.set(name, {
        kind: 'kb',
        knowledgeBaseId: k.knowledgeBaseId,
        kbName: k.knowledgeBase.name,
        settings: {
          topK: k.topK,
          rerankModelId: k.rerankModelId,
          deciderModelId: k.deciderModelId,
          deciderThreshold: k.deciderThreshold,
        },
        definition: {
          type: 'function',
          function: {
            name,
            description:
              k.knowledgeBase.description.trim() ||
              `Search the "${k.knowledgeBase.name}" knowledge base and return the most relevant passages.`,
            parameters: {
              type: 'object',
              properties: { query: { type: 'string', description: 'What to search for, in your own words.' } },
              required: ['query'],
            },
          },
        },
      });
    }

    // Only a website visitor can be handed to a person, and only inside a conversation. Eval
    // runs never get the tool: there is nobody to connect them to.
    const offerHuman = agent.liveChat && opts.source === 'widget' && (input.conversationId !== undefined || input.newConversation === true);
    assertNoReservedToolClash(bound.map((t) => t.function.name), { leadCapture: agent.leadCapture, liveChat: offerHuman });
    if (agent.leadCapture) {
      const settings = parseLeadSettings(agent.leadSettings);
      tools.set(LEAD_TOOL_NAME, { kind: 'lead', settings, definition: leadToolDefinition(settings, { liveChat: offerHuman }) });
    }
    if (offerHuman) tools.set(REQUEST_HUMAN_TOOL_NAME, { kind: 'human', definition: requestHumanToolDefinition() });

    if (input.newConversation) {
      const conv = await this.runs.createConversation({
        teamId,
        agentId: agent.id,
        // Whole characters only: half an emoji at the cut would fail the insert.
        title: sliceWhole((input.message ?? 'New conversation').replace(/\s+/g, ' ').trim(), 80),
        createdBy: opts.createdBy ?? null,
        visitorHash: opts.visitorHash ?? null,
      });
      conversationId = conv.id;
    }

    // A teammate's labelled lines read like the model's own replies unless it is told otherwise.
    const notes = history.some(isTeamLine) ? [TEAM_LINES_NOTE] : [];
    const all = buildRunMessages(rendered.messages as ChatMessage[], history, input.message, notes);
    // The run stores what it adds: the user turn (when given) and everything after it.
    const appendedFrom = input.message !== undefined ? all.length - 1 : all.length;
    return {
      agent,
      model,
      messages: all,
      appendedFrom,
      tools,
      promptVersionId: rendered.versionId,
      conversationId,
      callerVariables: input.variables ?? {},
      freeModel,
      visitorMessages: [
        ...history.filter((m) => m.role === 'user').map(messageText),
        ...(input.message !== undefined ? [input.message] : []),
      ],
    };
  }

  /**
   * Executes one tool call and returns the text handed back to the model. Never throws:
   * a failing tool is the model's problem to handle, so the failure goes back to it as
   * `{"error": "…"}`.
   */
  private async executeTool(
    teamId: string,
    gatewayCtx: GatewayCallContext,
    tools: Map<string, RunTool>,
    call: ToolCall,
    traceId: string,
    parentSpanRef: string,
    capture: boolean,
    leadCtx: LeadCallContext,
    humanCtx: HumanRequestContext | null,
    userMessage?: string,
  ): Promise<string> {
    const tool = tools.get(call.function.name);
    if (!tool) return JSON.stringify({ error: `No tool named ${call.function.name} is available to this agent.` });
    let args: Record<string, unknown>;
    try {
      const parsed = JSON.parse(call.function.arguments || '{}') as unknown;
      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) throw new Error('not an object');
      args = parsed as Record<string, unknown>;
    } catch {
      return JSON.stringify({ error: 'The arguments were not a valid JSON object.' });
    }

    try {
      if (tool.kind === 'kb') {
        const query = typeof args['query'] === 'string' ? args['query'].trim() : '';
        if (!query) return JSON.stringify({ error: 'query is required.' });
        return JSON.stringify(await this.searchWithSpan(teamId, gatewayCtx, tool, query, traceId, parentSpanRef, capture, userMessage));
      }
      if (tool.kind === 'sql') {
        const sql = typeof args['sql'] === 'string' ? args['sql'].trim() : '';
        if (!sql) return JSON.stringify({ error: 'sql is required.' });
        return JSON.stringify(await this.queryWithSpan(teamId, tool, sql, traceId, parentSpanRef, capture));
      }
      if (tool.kind === 'lead') {
        return JSON.stringify(await this.captureWithSpan(leadCtx, tool, args, parentSpanRef, capture));
      }
      if (tool.kind === 'human') {
        if (!humanCtx) return JSON.stringify({ error: `${REQUEST_HUMAN_TOOL_NAME} needs a conversation.` });
        return JSON.stringify(await this.requestWithSpan(humanCtx, traceId, args, parentSpanRef, capture));
      }
      const out = await this.toolExec.execute(
        tool.bound.toolId,
        teamId,
        { arguments: args, versionNumber: tool.bound.versionNumber, traceContext: { traceId, parentSpanId: parentSpanRef } },
        { capturePayloads: capture },
      );
      if (out.error) return JSON.stringify({ error: out.error.message, result: out.result });
      return typeof out.result === 'string' ? out.result : JSON.stringify(out.result ?? null);
    } catch (err) {
      return JSON.stringify({ error: err instanceof Error ? err.message : String(err) });
    }
  }

  /**
   * A knowledge-base search as a `retrieval` span, its query embedding (and its `rerank`
   * and `decision` spans) nested inside. Returns what the model sees: the kept hits, or the
   * not-found text when the decider dropped every candidate.
   */
  private async searchWithSpan(
    teamId: string,
    gatewayCtx: GatewayCallContext,
    tool: Extract<RunTool, { kind: 'kb' }>,
    query: string,
    traceId: string,
    parentSpanRef: string,
    capture: boolean,
    userMessage?: string,
  ): Promise<KbToolHit[] | { result: string }> {
    const spanRef = randomUUID();
    const startedAt = new Date();
    let hits: KbToolHit[] = [];
    let dropped = 0;
    let stages: KbSearchResult['stages'] = {};
    let failure: string | null = null;
    try {
      // Any agent run may embed its query on free-embedding (phase-6 FAQ Q22), so an agent moved
      // to the team's own chat model keeps its base when run by API key, SDK or evaluation. The
      // run's own origin, when it has one, is kept; `agent-run` admits no managed chat model.
      const found = await this.knowledge.search(
        { ...gatewayCtx, teamId, freeModelOrigin: gatewayCtx.freeModelOrigin ?? 'agent-run' },
        tool.knowledgeBaseId,
        query,
        tool.settings,
        { traceId, parentSpanRef: spanRef, capturePayloads: capture },
        userMessage ? { userMessage } : {},
      );
      stages = found.stages;
      dropped = found.dropped.length;
      hits = found.hits.map((h) => ({
        filename: h.filename,
        ...(h.sourceUrl ? { url: h.sourceUrl } : {}),
        content: h.content,
        score: Math.round(h.score * 1e4) / 1e4,
        ...(h.rerankScore !== undefined ? { rerankScore: h.rerankScore } : {}),
        ...(h.decision !== undefined ? { decision: h.decision } : {}),
      }));
      return hits.length === 0 && dropped > 0 ? { result: NO_RELEVANT_PASSAGE } : hits;
    } catch (err) {
      failure = err instanceof Error ? err.message : String(err);
      throw err;
    } finally {
      try {
        const span = await this.spans.appendSpan({
          teamId,
          traceId,
          spanRef,
          parentSpanRef,
          kind: 'retrieval',
          name: `search ${tool.kbName}`,
          status: failure ? 'error' : 'ok',
          startedAt,
          endedAt: new Date(),
          latencyMs: Date.now() - startedAt.getTime(),
          errorMessage: failure,
          attributes: {
            knowledgeBaseId: tool.knowledgeBaseId,
            topK: tool.settings.topK,
            hits: hits.length,
            dropped,
            ...(Object.keys(stages).length ? { stages } : {}),
          },
        });
        if (capture) await this.spans.writePayload(span.id, teamId, { input: { query }, output: hits });
      } catch (spanErr) {
        console.error('[agent-runner] failed to record retrieval span', spanErr);
      }
    }
  }

  /**
   * A tables-base SQL query as a `tool` span. A {@link SqlError} (bad SQL, busy, timeout,
   * too large) is rethrown for the caller to hand back to the model as `{"error": …}`.
   */
  private async queryWithSpan(
    teamId: string,
    tool: Extract<RunTool, { kind: 'sql' }>,
    sql: string,
    traceId: string,
    parentSpanRef: string,
    capture: boolean,
  ): Promise<SqlToolResult> {
    const spanRef = randomUUID();
    const startedAt = new Date();
    let result: SqlToolResult | null = null;
    let failure: string | null = null;
    try {
      const r = await this.tables.query(teamId, tool.knowledgeBaseId, sql);
      result = fitSqlResult({ columns: r.columns, rows: r.rows, rowCount: r.rowCount, truncated: r.truncated });
      return result;
    } catch (err) {
      failure = err instanceof Error ? err.message : String(err);
      throw err;
    } finally {
      try {
        const span = await this.spans.appendSpan({
          teamId,
          traceId,
          spanRef,
          parentSpanRef,
          kind: 'tool',
          name: `query ${tool.kbName}`,
          status: failure ? 'error' : 'ok',
          startedAt,
          endedAt: new Date(),
          latencyMs: Date.now() - startedAt.getTime(),
          errorMessage: failure,
          attributes: {
            knowledgeBaseId: tool.knowledgeBaseId,
            rowCount: result?.rowCount ?? 0,
            truncated: result?.truncated ?? false,
            ...(failure ? { error: failure } : {}),
          },
        });
        if (capture) await this.spans.writePayload(span.id, teamId, { input: { sql }, output: result?.rows ?? null });
      } catch (spanErr) {
        console.error('[agent-runner] failed to record query span', spanErr);
      }
    }
  }

  /**
   * A `capture_lead` call as a `tool` span. A refused call (no contact, one the visitor
   * never typed, a missing required field) is an `error` span and an `{"error": …}` for the
   * model, which asks the visitor again; it never fails the run.
   */
  private async captureWithSpan(
    ctx: LeadCallContext,
    tool: Extract<RunTool, { kind: 'lead' }>,
    args: Record<string, unknown>,
    parentSpanRef: string,
    capture: boolean,
  ): Promise<{ saved: true; message: string } | { error: string }> {
    const spanRef = randomUUID();
    const startedAt = new Date();
    let out: Awaited<ReturnType<LeadsService['capture']>> | null = null;
    let failure: string | null = null;
    try {
      out = await this.leads.capture(ctx, tool.settings, args);
      if (!out.ok) failure = out.error;
      return out.ok ? out.result : { error: out.error };
    } catch (err) {
      failure = err instanceof Error ? err.message : String(err);
      throw err;
    } finally {
      try {
        const span = await this.spans.appendSpan({
          teamId: ctx.teamId,
          traceId: ctx.traceId,
          spanRef,
          parentSpanRef,
          kind: 'tool',
          name: LEAD_TOOL_NAME,
          status: failure ? 'error' : 'ok',
          startedAt,
          endedAt: new Date(),
          latencyMs: Date.now() - startedAt.getTime(),
          errorMessage: failure,
          attributes: out?.ok
            ? { leadId: out.leadId, created: out.created, dryRun: out.dryRun }
            : { error: failure },
        });
        if (capture) {
          await this.spans.writePayload(span.id, ctx.teamId, {
            input: args,
            output: out?.ok ? out.result : { error: failure },
          });
        }
      } catch (spanErr) {
        console.error('[agent-runner] failed to record capture_lead span', spanErr);
      }
    }
  }

  /**
   * A `request_human` call as a `tool` span with the handover id and `connected` in its
   * attributes. The model gets only `connected` and the instruction, never the id.
   */
  private async requestWithSpan(
    ctx: HumanRequestContext,
    traceId: string,
    args: Record<string, unknown>,
    parentSpanRef: string,
    capture: boolean,
  ): Promise<{ connected: boolean; message: string }> {
    const spanRef = randomUUID();
    const startedAt = new Date();
    let out: HumanRequestResult | null = null;
    let failure: string | null = null;
    try {
      out = await this.handovers.request(ctx, typeof args['reason'] === 'string' ? args['reason'] : '');
      return { connected: out.connected, message: out.message };
    } catch (err) {
      failure = err instanceof Error ? err.message : String(err);
      throw err;
    } finally {
      try {
        const span = await this.spans.appendSpan({
          teamId: ctx.teamId,
          traceId,
          spanRef,
          parentSpanRef,
          kind: 'tool',
          name: REQUEST_HUMAN_TOOL_NAME,
          status: failure ? 'error' : 'ok',
          startedAt,
          endedAt: new Date(),
          latencyMs: Date.now() - startedAt.getTime(),
          errorMessage: failure,
          attributes: out ? { handoverId: out.handoverId, connected: out.connected } : { error: failure },
        });
        if (capture) {
          await this.spans.writePayload(span.id, ctx.teamId, {
            input: args,
            output: out ? { connected: out.connected, message: out.message } : { error: failure },
          });
        }
      } catch (spanErr) {
        console.error('[agent-runner] failed to record request_human span', spanErr);
      }
    }
  }

  /**
   * The conversation's mode for the completed event. A failed read must not fail a finished
   * run, so it is logged and reported as null.
   */
  private async modeAfterRun(conversationId: string | null): Promise<LiveChatMode | null> {
    if (!conversationId) return null;
    try {
      return await this.handovers.conversationMode(conversationId);
    } catch (err) {
      console.error('[agent-runner] could not read the conversation mode', err);
      return null;
    }
  }

  /** Closes the trace's root span, stores the run's final state and emits the last event. */
  private async finish(
    teamId: string,
    runId: string,
    prep: Prepared,
    traceId: string,
    agentSpanRef: string,
    startedAt: Date,
    capture: boolean,
    r: {
      status: 'succeeded' | 'max_steps' | 'failed';
      output: string | null;
      steps: number;
      error: { code: string; message: string } | null;
      appended: ChatMessage[];
      emit: (e: AgentRunEvent) => void;
      message: string | null;
    },
  ): Promise<AgentRunDto> {
    const endedAt = new Date();
    // The trace is best-effort, like every other span this runner writes: a failed span
    // write must never keep the run row from reaching its end state.
    try {
      const [stored] = await this.spans.upsertSpans(traceId, [
        {
          teamId,
          traceId,
          spanRef: agentSpanRef,
          kind: 'agent',
          name: prep.agent.name,
          status: r.status === 'failed' ? 'error' : 'ok',
          startedAt,
          endedAt,
          latencyMs: endedAt.getTime() - startedAt.getTime(),
          promptVersionId: prep.promptVersionId,
          errorMessage: r.error?.message ?? null,
          attributes: { agentId: prep.agent.id, runId, status: r.status, steps: r.steps },
        },
      ]);
      if (capture) {
        await this.spans.writePayload(stored!.id, teamId, {
          input: { message: r.message, variables: prep.callerVariables },
          output: r.output,
        });
      }
    } catch (spanErr) {
      console.error('[agent-runner] failed to record the agent span', spanErr);
    }
    const trace = await this.spans.findTraceById(traceId).catch(() => null);
    let row;
    try {
      row = await this.runs.finishRun(runId, {
        status: r.status,
        output: r.output,
        stepCount: r.steps,
        messages: r.appended as unknown as Prisma.InputJsonValue,
        totalTokens: trace?.totalTokens ?? null,
        costUsd: trace?.totalCostUsd ?? null,
        error: r.error ?? undefined,
        endedAt,
      });
    } catch (writeErr) {
      // The run's own content could not be stored. Record it as failed without that
      // content, so the row never stays `running` and no turn is replayed half-written.
      console.error(`[agent-runner] could not store run ${runId}`, writeErr);
      r = {
        ...r,
        status: 'failed',
        output: null,
        error: { code: 'RUN_RECORD_FAILED', message: 'The run finished but its result could not be stored.' },
      };
      row = await this.runs.finishRun(runId, { status: 'failed', output: null, stepCount: r.steps, messages: [], error: r.error!, endedAt });
    }
    if (prep.conversationId) await this.runs.touchConversation(prep.conversationId);
    // Fire and forget: the email must not delay or fail the answer. It never rejects.
    if (prep.freeModel) void notifyAnswerThresholds(teamId);
    const dto = toRunDto(row);
    // Read for both endings: a run that fails after `request_human` opened a handover leaves the
    // conversation `waiting`, and the widget must still learn it.
    const conversationMode = await this.modeAfterRun(prep.conversationId);
    if (r.status === 'failed') r.emit({ type: 'run.failed', run: dto, error: r.error!, conversationMode });
    else r.emit({ type: 'run.completed', run: dto, conversationMode });
    return dto;
  }
}

/**
 * Races a promise against the run's remaining time, so a provider or a tool that holds the
 * connection open cannot keep a run past its deadline.
 */
async function withDeadline<T>(p: Promise<T>, remainingMs: number, totalMs: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new RunTimeoutError(totalMs)), remainingMs);
  });
  // The losing promise still settles later; swallow that so it is not an unhandled rejection.
  p.catch(() => undefined);
  try {
    return await Promise.race([p, timeout]);
  } finally {
    clearTimeout(timer);
  }
}
