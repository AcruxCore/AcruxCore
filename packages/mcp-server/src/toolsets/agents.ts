import { z } from 'zod';
import type { AcruxCoreClient } from '../client';
import { AcruxCoreApiError } from '../errors';
import { listSummary, okResult } from '../format';
import { resolveAgentRef, resolveKnowledgeBaseRef, resolveModelRef, resolvePromptRef } from '../refs';
import { defineTool, type AnyToolDefinition } from './types';

/** An agent reference accepted by every tool here. */
const agentRef = z.string().min(1).describe('Agent name or UUID. Names are resolved for you.');

/**
 * Longest an agent run may stream before this client gives up: the server's own 300 s run
 * deadline plus room for the final event to arrive.
 */
const RUN_STREAM_TIMEOUT_MS = 330_000;

/** One knowledge base attached to an agent, with how the agent searches it. */
const knowledgeBaseAttachment = z.object({
  knowledge_base: z.string().min(1).describe('Knowledge base name or UUID.'),
  top_k: z.number().int().min(1).max(20).optional().describe('Chunks per search. Default 5.'),
  rerank_model: z
    .string()
    .nullable()
    .optional()
    .describe('Public name or UUID of a "rerank" model applied to the hits, or null for none.'),
  decider_model: z
    .string()
    .nullable()
    .optional()
    .describe('Public name or UUID of a "decision" model that drops irrelevant chunks, or null for none.'),
  decider_threshold: z.number().min(0).max(1).optional().describe('Default 0.5.'),
});

/** The fields of an agent this toolset reads. */
interface AgentRow {
  id: string;
  name: string;
  knowledgeBases?: Array<{ name: string; toolName: string }>;
  tools?: Array<{ name: string }>;
  warnings?: string[];
}

/** The fields of a run this toolset reads. */
interface AgentRunRow {
  id: string;
  status: string;
  output: string | null;
  conversationId: string | null;
  traceId: string | null;
  stepCount: number;
  error: { code: string; message: string } | null;
}

/** The events `POST /agents/:ref/runs` streams. */
type RunEvent =
  | { type: 'run.started'; runId: string; traceId: string; conversationId: string | null }
  | { type: 'step.llm' | 'step.tool' }
  | { type: 'run.completed'; run: AgentRunRow }
  // `run` is absent when the server failed after the stream opened and has no run to send.
  | { type: 'run.failed'; run?: AgentRunRow; error: { code: string; message: string } };

/**
 * Tools for server-side agents: a registry prompt (through one of its aliases), the
 * catalog tools bound to that prompt, up to five knowledge bases and a model, run in a
 * tool loop on the AcruxCore server.
 *
 * What the descriptions must carry: an agent has no tool list of its own. Its tools are
 * the ones bound to its prompt (sync_catalog_tool plus the prompt's tool binding), and
 * each attached knowledge base becomes one more tool, `search_<name>`.
 */
export const agentTools: AnyToolDefinition[] = [
  defineTool({
    name: 'list_agents',
    title: 'List agents',
    toolset: 'agents',
    readOnlyHint: true,
    description:
      'List the team\'s server-side agents with their prompt and alias, model, attached ' +
      'knowledge bases, tools, and any warnings that stop an agent from running.',
    inputSchema: {},
    async handler(_args, { client, config }) {
      const result = await client.get<{ data?: AgentRow[] }>('/agents');
      const count = result.data?.length ?? 0;
      return okResult(count === 0 ? 'No agents found.' : `${count} agent(s).`, result, config.maxTextBytes);
    },
  }),

  defineTool({
    name: 'get_agent',
    title: 'Get an agent',
    toolset: 'agents',
    readOnlyHint: true,
    description:
      'Read one agent: prompt and alias, model, step limit, each knowledge base with the ' +
      'tool name the model calls it by, the prompt\'s tools, and warnings (such as a ' +
      '"client" tool, which a server-side run cannot execute).',
    inputSchema: { agent: agentRef },
    async handler({ agent }, { client, config }) {
      const id = await resolveAgentRef(client, agent);
      const row = await client.get<AgentRow>(`/agents/${id}`);
      return okResult(summarizeAgent('Agent', row), row, config.maxTextBytes);
    },
  }),

  defineTool({
    name: 'create_agent',
    title: 'Create an agent',
    toolset: 'agents',
    readOnlyHint: false,
    description:
      'Build a server-side agent from a registry prompt and up to 5 knowledge bases. The ' +
      'prompt (read through prompt_alias, default "production") is the system prompt, and ' +
      'its bound catalog tools are the agent\'s tools; each knowledge base adds a ' +
      'search_<name> tool. model overrides the prompt version\'s default model. Run it with ' +
      'run_agent.',
    inputSchema: {
      name: z.string().min(1).max(100).describe('Unique within the team. run_agent accepts it.'),
      description: z.string().max(1000).optional(),
      prompt: z.string().min(1).describe('Registry prompt name or UUID.'),
      prompt_alias: z.string().min(1).max(100).optional().describe('Alias to read the prompt through. Default "production".'),
      model: z
        .string()
        .optional()
        .describe('Public name or UUID of a "chat" model. Omit to use the prompt version\'s default model.'),
      max_steps: z.number().int().min(1).max(25).optional().describe('Most model calls per run. Default 8.'),
      knowledge_bases: z.array(knowledgeBaseAttachment).max(5).optional(),
    },
    async handler(args, { client, config }) {
      const body: Record<string, unknown> = {
        name: args.name,
        promptId: await resolvePromptRef(client, args.prompt),
      };
      if (args.description !== undefined) body.description = args.description;
      if (args.prompt_alias !== undefined) body.promptAlias = args.prompt_alias;
      if (args.model !== undefined) body.modelId = await resolveModelRef(client, args.model, 'chat');
      if (args.max_steps !== undefined) body.maxSteps = args.max_steps;
      if (args.knowledge_bases !== undefined) {
        body.knowledgeBases = await resolveAttachments(client, args.knowledge_bases);
      }
      const created = await client.post<AgentRow>('/agents', body);
      return okResult(summarizeAgent('Created agent', created), created, config.maxTextBytes);
    },
  }),

  defineTool({
    name: 'update_agent',
    title: 'Update an agent',
    toolset: 'agents',
    readOnlyHint: false,
    description:
      'Change an agent. Only the fields sent change. knowledge_bases, when sent, replaces ' +
      'the whole list (send [] to detach all). Send model as null to go back to the ' +
      'prompt version\'s default model.',
    inputSchema: {
      agent: agentRef,
      name: z.string().min(1).max(100).optional(),
      description: z.string().max(1000).optional(),
      prompt: z.string().min(1).optional().describe('Registry prompt name or UUID.'),
      prompt_alias: z.string().min(1).max(100).optional(),
      model: z.string().nullable().optional().describe('Public name or UUID of a "chat" model, or null.'),
      max_steps: z.number().int().min(1).max(25).optional(),
      knowledge_bases: z.array(knowledgeBaseAttachment).max(5).optional(),
    },
    async handler({ agent, ...args }, { client, config }) {
      const id = await resolveAgentRef(client, agent);
      const body: Record<string, unknown> = {};
      if (args.name !== undefined) body.name = args.name;
      if (args.description !== undefined) body.description = args.description;
      if (args.prompt !== undefined) body.promptId = await resolvePromptRef(client, args.prompt);
      if (args.prompt_alias !== undefined) body.promptAlias = args.prompt_alias;
      if (args.model !== undefined) {
        body.modelId = args.model === null ? null : await resolveModelRef(client, args.model, 'chat');
      }
      if (args.max_steps !== undefined) body.maxSteps = args.max_steps;
      if (args.knowledge_bases !== undefined) {
        body.knowledgeBases = await resolveAttachments(client, args.knowledge_bases);
      }
      const updated = await client.patch<AgentRow>(`/agents/${id}`, body);
      return okResult(summarizeAgent('Updated agent', updated), updated, config.maxTextBytes);
    },
  }),

  defineTool({
    name: 'run_agent',
    title: 'Run an agent',
    toolset: 'agents',
    readOnlyHint: false,
    description:
      'Send a message to an agent and wait for its answer. The agent runs its tool loop ' +
      'on the server (up to 300 s) and every model call, search and tool call lands in one ' +
      'trace (get_trace with the returned trace id). Set new_conversation to start a ' +
      'conversation, then pass the returned conversation_id to continue it: the agent sees ' +
      'the earlier turns.',
    inputSchema: {
      agent: agentRef,
      message: z.string().min(1).max(100_000).optional().describe('The user\'s turn.'),
      variables: z
        .record(z.unknown())
        .optional()
        .describe('Values for the prompt\'s template variables.'),
      conversation_id: z.string().uuid().optional().describe('Continue this conversation.'),
      new_conversation: z.boolean().optional().describe('Start a conversation and return its id.'),
    },
    async handler({ agent, message, variables, conversation_id, new_conversation }, { client, config }) {
      const body: Record<string, unknown> = { stream: true };
      if (message !== undefined) body.message = message;
      if (variables !== undefined) body.variables = variables;
      if (conversation_id !== undefined) body.conversationId = conversation_id;
      if (new_conversation !== undefined) body.newConversation = new_conversation;

      // Streamed, not a plain POST: the API sends a heartbeat every 15 s, so a long run
      // is not cut by an idle proxy between here and the server.
      let runId: string | undefined;
      const path = `/agents/${encodeURIComponent(agent.trim())}/runs`;
      const timeoutMs = Math.max(config.timeoutMs, RUN_STREAM_TIMEOUT_MS);
      const stillRecorded = () => (runId ? ` Run ${runId} is still recorded; read it with get_agent_run.` : '');
      try {
        for await (const event of client.postEventStream<RunEvent>(path, body, timeoutMs)) {
          if (event.type === 'run.started') runId = event.runId;
          if (event.type === 'run.completed') {
            return okResult(summarizeRun(event.run), event.run, config.maxTextBytes);
          }
          if (event.type === 'run.failed') {
            if (event.run) return okResult(summarizeRun(event.run), event.run, config.maxTextBytes);
            // The server failed after the stream opened and has no run to send: its error
            // and the run id are all the model can act on.
            throw new AcruxCoreApiError(
              `POST ${path}`,
              500,
              event.error?.code ?? 'INTERNAL_ERROR',
              `${event.error?.message ?? 'The run failed on the server.'}${stillRecorded()}`,
            );
          }
        }
      } catch (err) {
        // A dropped connection or the stream timeout: the run goes on, so name it.
        if (err instanceof AcruxCoreApiError && err.code === 'STREAM_ENDED') {
          throw new AcruxCoreApiError(err.request, 0, 'STREAM_ENDED', `${err.message}${stillRecorded()}`);
        }
        throw err;
      }
      throw new AcruxCoreApiError(
        `POST ${path}`,
        0,
        'STREAM_ENDED',
        `The run stream ended before the run finished.${stillRecorded()}`,
      );
    },
  }),

  defineTool({
    name: 'list_agent_runs',
    title: 'List an agent\'s runs',
    toolset: 'agents',
    readOnlyHint: true,
    description:
      'List an agent\'s runs, newest first, with status, output, step count, tokens, cost ' +
      'and trace id. Runs come from the API, the dashboard, evals and the website widget.',
    inputSchema: {
      agent: agentRef,
      page: z.number().int().positive().optional().describe('1-based page number.'),
      limit: z.number().int().positive().max(100).optional().describe('Results per page, max 100.'),
    },
    async handler({ agent, page, limit }, { client, config }) {
      const id = await resolveAgentRef(client, agent);
      const result = await client.get<{ data?: unknown[]; total?: number; page?: number }>(
        `/agents/${id}/runs`,
        { page, limit },
      );
      return okResult(listSummary('runs', result), result, config.maxTextBytes);
    },
  }),

  defineTool({
    name: 'get_agent_run',
    title: 'Get an agent run',
    toolset: 'agents',
    readOnlyHint: true,
    description:
      'Read one agent run with each step: the model\'s replies and tool calls, and every ' +
      'tool result\'s preview.',
    inputSchema: {
      agent: agentRef,
      run_id: z.string().uuid(),
    },
    async handler({ agent, run_id }, { client, config }) {
      const id = await resolveAgentRef(client, agent);
      const run = await client.get<AgentRunRow>(`/agents/${id}/runs/${run_id}`);
      return okResult(summarizeRun(run), run, config.maxTextBytes);
    },
  }),
];

/**
 * Turns the tool-facing attachment list into the API's, resolving every name to an id.
 *
 * @param client - REST client.
 * @param attachments - Knowledge bases as the tool received them.
 * @returns The `knowledgeBases` array `POST /agents` and `PATCH /agents/:id` take.
 * @throws {AcruxCoreApiError} `NOT_FOUND` for an unknown base or model name.
 */
async function resolveAttachments(
  client: AcruxCoreClient,
  attachments: Array<z.infer<typeof knowledgeBaseAttachment>>,
): Promise<Array<Record<string, unknown>>> {
  return Promise.all(
    attachments.map(async (kb) => {
      const out: Record<string, unknown> = {
        knowledgeBaseId: await resolveKnowledgeBaseRef(client, kb.knowledge_base),
      };
      if (kb.top_k !== undefined) out.topK = kb.top_k;
      if (kb.rerank_model !== undefined) {
        out.rerankModelId = kb.rerank_model === null ? null : await resolveModelRef(client, kb.rerank_model, 'rerank');
      }
      if (kb.decider_model !== undefined) {
        out.deciderModelId =
          kb.decider_model === null ? null : await resolveModelRef(client, kb.decider_model, 'decision');
      }
      if (kb.decider_threshold !== undefined) out.deciderThreshold = kb.decider_threshold;
      return out;
    }),
  );
}

/**
 * One line naming an agent, its tools and its warnings.
 *
 * @param verb - Leading words, e.g. `Created agent`.
 * @param agent - The agent as the API returned it.
 * @returns The summary line.
 */
function summarizeAgent(verb: string, agent: AgentRow): string {
  const tools = [
    ...(agent.knowledgeBases ?? []).map((kb) => kb.toolName),
    ...(agent.tools ?? []).map((tool) => tool.name),
  ];
  const toolText = tools.length > 0 ? `tools: ${tools.join(', ')}` : 'no tools';
  const warnings = agent.warnings?.length ? ` Warnings: ${agent.warnings.join(' ')}` : '';
  return `${verb} "${agent.name}" (${agent.id}) — ${toolText}.${warnings}`;
}

/**
 * One line naming a run's outcome and the ids the next call needs.
 *
 * @param run - The run as the API returned it.
 * @returns The summary line.
 */
function summarizeRun(run: AgentRunRow): string {
  const ids = [
    `run_id ${run.id}`,
    run.traceId ? `trace_id ${run.traceId}` : null,
    run.conversationId ? `conversation_id ${run.conversationId}` : null,
  ]
    .filter(Boolean)
    .join(', ');
  const outcome = run.error ? `${run.status}: ${run.error.code} — ${run.error.message}` : run.status;
  return `Run ${outcome} after ${run.stepCount} step(s) (${ids}).`;
}
