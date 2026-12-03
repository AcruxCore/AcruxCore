import { acruxcoreError } from './error';
import type { NamespaceHost } from './host';

/** One step of a finished agent run. */
export type AgentStep =
  | { kind: 'llm'; content: string | null; toolCalls: Array<{ name: string; arguments: string }> }
  | { kind: 'tool'; name: string; ok: boolean; preview: string };

/** A server-side agent run, as `POST /agents/:ref/runs` returns it. */
export interface AgentRun {
  id: string;
  agentId: string;
  conversationId: string | null;
  /** `max_steps`: the model was still calling tools when the agent's step limit was reached. */
  status: 'running' | 'succeeded' | 'failed' | 'max_steps';
  source: string;
  input: { message: string | null; variables: Record<string, unknown> };
  /** The final answer; may be empty for a `max_steps` or `failed` run. */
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

/** An event of a streaming agent run, in the order the server sends them. */
export type AgentRunEvent =
  | { type: 'run.started'; runId: string; traceId: string; conversationId: string | null }
  | { type: 'step.llm'; step: number; content: string | null; toolCalls: Array<{ name: string; arguments: string }> }
  | { type: 'step.tool'; step: number; name: string; ok: boolean; preview: string }
  | { type: 'run.completed'; run: AgentRun }
  /**
   * `run` is absent when the server failed after the stream opened and could not record
   * the run's end; `error` then holds the server's error.
   */
  | { type: 'run.failed'; run?: AgentRun; error: { code: string; message: string } };

/** What to send to an agent. */
export interface RunAgentOptions {
  /** The user's turn. */
  message?: string;
  /** Values for the agent prompt's template variables. */
  variables?: Record<string, unknown>;
  /** Continue this conversation; the agent sees its earlier turns. */
  conversationId?: string;
  /** Start a conversation; its id comes back on the run (and on `run.started`). */
  newConversation?: boolean;
}

/** A knowledge base attached to an agent. */
export interface AgentKnowledgeBase {
  id: string;
  name: string;
  /** The function name the model searches it by, e.g. `search_trip_itineraries`. */
  toolName: string;
  topK: number;
  /** The rerank model (kind `rerank`) applied to this base's hits, or null for none. */
  rerankModelId: string | null;
  /** The rerank model's public name. */
  rerankModel: string | null;
  /** The decision model that drops irrelevant chunks, or null for none. */
  deciderModelId: string | null;
  /** The decision model's public name. */
  deciderModel: string | null;
  /** Chunks the decider rates below this are dropped. 0–1. */
  deciderThreshold: number;
}

/** A server-side agent, as the API returns it. */
export interface Agent {
  id: string;
  name: string;
  description: string;
  promptId: string;
  promptName: string;
  /** The prompt alias the agent follows; a promote to it changes the agent's prompt. */
  promptAlias: string;
  modelId: string | null;
  /** The override model's public name; null runs the prompt version's default model. */
  model: string | null;
  maxSteps: number;
  knowledgeBases: AgentKnowledgeBase[];
  /** The tools bound to the prompt, which the agent may call. */
  tools: Array<{ name: string; executorType: 'client' | 'http'; versionNumber: number }>;
  /** Reasons the agent cannot run as configured, e.g. a `client` tool on its prompt. */
  warnings: string[];
  createdAt: string;
  updatedAt: string;
}

/** What `agents.create` takes. */
export interface CreateAgentInput {
  /** Unique per team; `agents.run` accepts it in place of the id. */
  name: string;
  description?: string;
  /** The prompt whose messages and bound tools the agent uses. */
  promptId: string;
  /** The prompt alias to follow. Default `production`. */
  promptAlias?: string;
  /** A gateway model id; null or omitted runs the prompt version's default model. */
  modelId?: string | null;
  /** Most model calls in one run, 1–25. Default 8. */
  maxSteps?: number;
  /** Knowledge bases to search (at most 5); each becomes a `search_<name>` tool. `topK` 1–20, default 5. */
  knowledgeBases?: Array<{
    knowledgeBaseId: string;
    topK?: number;
    /** A gateway model id of kind `rerank` (on the team's Jina connection), or null. */
    rerankModelId?: string | null;
    /** A gateway model served by the Decisions API, or null. */
    deciderModelId?: string | null;
    /** 0–1, default 0.5. */
    deciderThreshold?: number;
  }>;
}

/** What `agents.update` takes; `knowledgeBases`, when sent, replaces the whole list. */
export type UpdateAgentInput = Partial<CreateAgentInput>;

/** One page of an agent's runs, newest first. */
export interface AgentRunPage {
  data: AgentRun[];
  total: number;
  page: number;
  limit: number;
}

/**
 * Server-side agents, reached as `hub.agents`. The agent's tool loop runs on AcruxCore,
 * not in this process: the agent's prompt, its bound HTTP tools and its knowledge bases
 * are all called there, and the whole run is one trace.
 *
 * `run` and `stream` use the streaming form of the endpoint, so a long run is never cut
 * off by a proxy's idle timeout: the server sends a heartbeat while a step is slow.
 */
export class AgentsNamespace {
  constructor(private readonly client: NamespaceHost) {}

  /**
   * Runs an agent and waits for it to finish.
   *
   * @param agent - The agent's id or exact name.
   * @param options - The message, prompt variables and conversation choice.
   * @returns The finished run. A run that failed after it started (`status: 'failed'`)
   *   is returned, not thrown, so its `traceId` and `error` can be read.
   * @throws {acruxcoreError} API_ERROR when the run is refused before it starts (an
   *   unknown agent, a missing variable, a `client` tool on the prompt), or when the
   *   server fails after the run started and sends no run (`body` holds its error);
   *   STREAM_ENDED when the connection closes or drops before the run finishes (fetch it
   *   later by id).
   */
  async run(agent: string, options: RunAgentOptions = {}): Promise<AgentRun> {
    let runId: string | undefined;
    for await (const event of this.stream(agent, options)) {
      if (event.type === 'run.started') runId = event.runId;
      if (event.type === 'run.completed') return event.run;
      if (event.type === 'run.failed') {
        if (event.run) return event.run;
        // The server's fallback frame: it failed after the stream opened and has no run
        // to send. Its error is all there is, so it is thrown rather than lost.
        throw new acruxcoreError(
          `acruxcore: the agent run failed on the server: ${event.error?.message ?? 'no detail'}${runHint(runId)}.`,
          'API_ERROR',
          undefined,
          { error: event.error },
        );
      }
    }
    throw streamEnded('the agent run stream ended before the run finished', runId);
  }

  /**
   * Runs an agent and yields each step as it happens.
   *
   * @param agent - The agent's id or exact name.
   * @param options - As for {@link run}.
   * @returns An async iterator of {@link AgentRunEvent}, ending with `run.completed` or `run.failed`.
   *   Stopping early (`break`) cancels the response, which frees the connection.
   * @throws {acruxcoreError} API_ERROR when the run is refused before it starts;
   *   STREAM_ENDED, naming the run, when the connection drops mid-stream.
   */
  async *stream(agent: string, options: RunAgentOptions = {}): AsyncGenerator<AgentRunEvent> {
    const response = await this.client._request(
      'POST',
      `/agents/${encodeURIComponent(agent)}/runs`,
      { ...options, stream: true },
      'running agent',
      { Accept: 'text/event-stream' },
    );
    if (!response.ok || !response.body) {
      await this.client._parseJsonOrThrow(response, 'running agent');
      return;
    }
    let runId: string | undefined;
    try {
      for await (const event of readSseEvents<AgentRunEvent>(response.body)) {
        if (event.type === 'run.started') runId = event.runId;
        yield event;
      }
    } catch (err) {
      // A dropped connection makes fetch's reader reject (undici's `TypeError: terminated`).
      // The run goes on and is recorded on the server, so the caller gets its id.
      if (err instanceof acruxcoreError || err instanceof SyntaxError) throw err;
      const reason = err instanceof Error ? err.message : String(err);
      throw streamEnded(`the agent run stream broke off (${reason})`, runId);
    }
  }

  /**
   * Creates an agent: a prompt (through one of its aliases), the tools bound to that
   * prompt, and the knowledge bases listed here. Knowledge bases need no tool binding.
   *
   * @param input - Name, prompt and optional model, step limit and knowledge bases.
   * @returns The new agent, with each knowledge base's `toolName`.
   * @throws {acruxcoreError} API_ERROR 404 for an unknown prompt, alias, model or
   *   knowledge base; 409 `AGENT_NAME_TAKEN` or `AGENT_TOOL_NAME_CLASH`.
   */
  async create(input: CreateAgentInput): Promise<Agent> {
    return this.json('POST', '/agents', input, 'creating agent');
  }

  /**
   * Lists the team's agents.
   *
   * @returns Every agent.
   * @throws {acruxcoreError} API_ERROR on a non-2xx response.
   */
  async list(): Promise<Agent[]> {
    return (await this.json<{ data: Agent[] }>('GET', '/agents', undefined, 'listing agents')).data;
  }

  /**
   * Fetches one agent.
   *
   * @param id - The agent's id.
   * @returns The agent.
   * @throws {acruxcoreError} API_ERROR 404 for an unknown agent.
   */
  async get(id: string): Promise<Agent> {
    return this.json('GET', `/agents/${encodeURIComponent(id)}`, undefined, 'fetching agent');
  }

  /**
   * Updates an agent. Sending `knowledgeBases` replaces the whole list.
   *
   * @param id - The agent's id.
   * @param input - The fields to change.
   * @returns The updated agent.
   * @throws {acruxcoreError} API_ERROR 404 / 409 as for {@link create}.
   */
  async update(id: string, input: UpdateAgentInput): Promise<Agent> {
    return this.json('PATCH', `/agents/${encodeURIComponent(id)}`, input, 'updating agent');
  }

  /**
   * Deletes an agent. Its runs and conversations stay readable in traces.
   *
   * @param id - The agent's id.
   * @throws {acruxcoreError} API_ERROR 404 for an unknown agent.
   */
  async delete(id: string): Promise<void> {
    const response = await this.client._request('DELETE', `/agents/${encodeURIComponent(id)}`, undefined, 'deleting agent');
    if (!response.ok) await this.client._parseJsonOrThrow(response, 'deleting agent');
  }

  /**
   * Lists an agent's runs, newest first.
   *
   * @param id - The agent's id.
   * @param options - `page` (from 1) and `limit` (1–100).
   * @returns One page of runs and the total.
   * @throws {acruxcoreError} API_ERROR 404 for an unknown agent.
   */
  async listRuns(id: string, options: { page?: number; limit?: number } = {}): Promise<AgentRunPage> {
    const params = new URLSearchParams();
    if (options.page !== undefined) params.set('page', String(options.page));
    if (options.limit !== undefined) params.set('limit', String(options.limit));
    const qs = params.toString();
    return this.json('GET', `/agents/${encodeURIComponent(id)}/runs${qs ? `?${qs}` : ''}`, undefined, 'listing agent runs');
  }

  /**
   * Fetches one run, with its steps. Use it for a run whose stream ended early.
   *
   * @param id - The agent's id.
   * @param runId - The run's id.
   * @returns The run; `status: 'running'` while it is still going.
   * @throws {acruxcoreError} API_ERROR 404 for an unknown run.
   */
  async getRun(id: string, runId: string): Promise<AgentRun> {
    return this.json('GET', `/agents/${encodeURIComponent(id)}/runs/${encodeURIComponent(runId)}`, undefined, 'fetching agent run');
  }

  private async json<T>(method: string, path: string, body: object | undefined, context: string): Promise<T> {
    const response = await this.client._request(method, path, body, context);
    return (await this.client._parseJsonOrThrow(response, context)) as T;
  }
}

/**
 * The hint naming a run that is still recorded on the server.
 *
 * @param runId - The id from `run.started`, or undefined when none arrived.
 * @returns ` (run … is still recorded; …)`, or an empty string.
 */
function runHint(runId: string | undefined): string {
  return runId ? ` (run ${runId} is still recorded; fetch it from GET /agents/:id/runs/${runId})` : '';
}

/**
 * The STREAM_ENDED error for a run whose stream stopped before its last event.
 *
 * @param what - What happened, e.g. `the agent run stream ended before the run finished`.
 * @param runId - The id from `run.started`, if one arrived.
 * @returns The error to throw.
 */
function streamEnded(what: string, runId: string | undefined): acruxcoreError {
  return new acruxcoreError(`acruxcore: ${what}${runHint(runId)}.`, 'STREAM_ENDED');
}

/**
 * Reads Server-Sent Events frames off a byte stream. Comment lines (the `: ping`
 * heartbeat) are skipped; a frame's `data:` lines are joined and parsed as JSON. A last
 * frame cut off mid-way is dropped rather than thrown as a JSON error.
 *
 * The reader is cancelled and released however the loop ends, a caller's early `break`
 * included: otherwise the body stays locked and its socket held until the server ends
 * the run.
 *
 * @param body - The response body.
 * @returns Each frame's parsed data, in order.
 * @throws Whatever the body's reader throws, e.g. fetch's `TypeError` for a dropped connection.
 */
export async function* readSseEvents<T>(body: ReadableStream<Uint8Array>): AsyncGenerator<T> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  const parse = (frame: string): T | undefined => {
    const data = frame
      .split('\n')
      .filter((l) => l.startsWith('data:'))
      .map((l) => l.slice(5).replace(/^ /, ''))
      .join('\n');
    return data ? (JSON.parse(data) as T) : undefined;
  };
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      // Normalised on the whole buffer: a CRLF can be split between two reads.
      buffer = (buffer + decoder.decode(value, { stream: true })).replace(/\r\n/g, '\n');
      let cut: number;
      while ((cut = buffer.indexOf('\n\n')) !== -1) {
        const event = parse(buffer.slice(0, cut));
        buffer = buffer.slice(cut + 2);
        if (event !== undefined) yield event;
      }
    }
  } finally {
    // A no-op once the body has ended; after an early exit it closes the connection.
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
  // A frame is complete only once its blank line arrives. What is left was cut off mid-way
  // (a proxy dropped the connection); the caller sees the stream end without a final event.
  let tail: T | undefined;
  try {
    tail = parse(buffer.trim());
  } catch {
    tail = undefined;
  }
  if (tail !== undefined) yield tail;
}
