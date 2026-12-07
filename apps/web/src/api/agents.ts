import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, responseError } from './client';
import { keys } from './queryClient';
import { SseFrameParser } from './sse-frames';
import type { QuerySettings } from './knowledge';

/** A knowledge base attached to an agent, with how this agent searches it. */
export interface AgentKnowledgeBase extends QuerySettings {
  id: string;
  name: string;
  /** The function name the model calls it by: `search_<name>` for documents, `query_<name>` for tables. */
  toolName: string;
  /** The rerank model's public name, or null for none. */
  rerankModel: string | null;
  /** The decision model's public name, or null for none. */
  deciderModel: string | null;
}

/** One attachment as the agent save sends it. */
export interface AgentKnowledgeBaseInput extends QuerySettings {
  knowledgeBaseId: string;
}

/** A tool the agent's prompt binds. */
export interface AgentTool {
  name: string;
  executorType: 'client' | 'http';
  versionNumber: number;
}

/** How a lead must be reachable. `either` needs at least one of the two. */
export type LeadContact = 'email' | 'phone' | 'either';

/** One custom field the `capture_lead` tool asks the model to fill. */
export interface LeadField {
  /** Parameter name: lowercase letters, digits and underscores, starting with a letter. */
  key: string;
  label: string;
  /** What the model reads as the parameter's description. */
  hint: string;
  required: boolean;
}

/** An agent's lead settings: they shape the `capture_lead` tool, not the prompt. */
export interface LeadSettings {
  contact: LeadContact;
  fields: LeadField[];
}

export type LeadStatus = 'new' | 'contacted' | 'closed';

/** A visitor's contact details saved by an agent's `capture_lead` tool. */
export interface AgentLead {
  id: string;
  email: string | null;
  phone: string | null;
  name: string | null;
  topic: string;
  /** The visitor asked to talk to a person. */
  handoff: boolean;
  /** Custom values by field key, as saved; may hold keys of fields since removed. */
  details: Record<string, string>;
  status: LeadStatus;
  source: 'website' | 'app';
  conversationId: string | null;
  runId: string | null;
  traceId: string | null;
  createdAt: string;
  updatedAt: string;
}

/** A server-side agent (phase 6). */
export interface Agent {
  id: string;
  name: string;
  description: string;
  promptId: string;
  promptName: string;
  promptAlias: string;
  modelId: string | null;
  /** The override model's public name; null runs the prompt version's default model. */
  model: string | null;
  maxSteps: number;
  knowledgeBases: AgentKnowledgeBase[];
  tools: AgentTool[];
  /** Whether runs offer the model the built-in `capture_lead` tool. */
  leadCapture: boolean;
  leadSettings: LeadSettings;
  /** Whether the built-in `request_human` tool is offered (live handover to the team). */
  liveChat: boolean;
  /** Seconds a visitor waits for a teammate before the chat falls back (30-600). */
  liveChatWaitSeconds: number;
  /** Why the agent cannot run as configured. */
  warnings: string[];
  createdAt: string;
  updatedAt: string;
}

export interface AgentInput {
  name: string;
  description?: string;
  promptId: string;
  promptAlias?: string;
  modelId?: string | null;
  maxSteps?: number;
  /** Replaces the whole list. Rerank and decider settings must be off for a tables base. */
  knowledgeBases?: AgentKnowledgeBaseInput[];
  leadCapture?: boolean;
  /** Replaces the whole settings object. */
  leadSettings?: LeadSettings;
  liveChat?: boolean;
  liveChatWaitSeconds?: number;
}

/** One step of a run. */
export type AgentStep =
  | { kind: 'llm'; content: string | null; toolCalls: Array<{ name: string; arguments: string }> }
  | { kind: 'tool'; name: string; ok: boolean; preview: string };

export type AgentRunStatus = 'running' | 'succeeded' | 'failed' | 'max_steps';

/** One run of an agent. */
export interface AgentRun {
  id: string;
  agentId: string;
  conversationId: string | null;
  status: AgentRunStatus;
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

/** A chat thread with an agent. */
export interface AgentConversation {
  id: string;
  agentId: string;
  title: string;
  /** `website` when a visitor started it from the embedded widget. */
  source: 'website' | 'app';
  createdAt: string;
  updatedAt: string;
  /** Whether a live chat handover was ever requested here; drives the "Website · Team" label. */
  hasLiveChat: boolean;
}

/** Handover mode of a conversation. */
export type LiveChatMode = 'agent' | 'waiting' | 'human';

/** One stored live chat line: a visitor or teammate message, or an `event` row. */
export interface LiveMessage {
  id: string;
  kind: 'visitor' | 'member' | 'event';
  /** For `event` rows: what happened (`member_joined`, `timed_out`, ...); else null. */
  event: string | null;
  content: string;
  /** The teammate's full display name; null when the row has none. */
  name: string | null;
  createdAt: string;
}

/** Events a streamed run sends, in order. */
export type AgentRunEvent =
  | { type: 'run.started'; runId: string; traceId: string; conversationId: string | null }
  | { type: 'step.llm'; step: number; content: string | null; toolCalls: Array<{ name: string; arguments: string }> }
  | { type: 'step.tool'; step: number; name: string; ok: boolean; preview: string }
  | { type: 'run.completed'; run: AgentRun }
  | { type: 'run.failed'; run?: AgentRun; error: { code: string; message: string } };

/** List the team's agents. */
export function useAgents() {
  return useQuery({
    queryKey: keys.agents,
    queryFn: async () => (await api<{ data: Agent[] }>('/agents')).data,
  });
}

/** One agent. */
export function useAgent(id: string) {
  return useQuery({ queryKey: keys.agent(id), queryFn: () => api<Agent>(`/agents/${id}`), enabled: !!id });
}

/** Create an agent (editor+). */
export function useCreateAgent() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: AgentInput) => api<Agent>('/agents', { method: 'POST', body }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['agents'] }),
  });
}

/** Update an agent; `knowledgeBases` replaces the whole list (editor+). */
export function useUpdateAgent(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: Partial<AgentInput>) => api<Agent>(`/agents/${id}`, { method: 'PATCH', body }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['agents'] }),
  });
}

/** Delete an agent (editor+). Its runs stay in history. */
export function useDeleteAgent() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api<void>(`/agents/${id}`, { method: 'DELETE' }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['agents'] }),
  });
}

/** One page of an agent's runs, newest first. */
export function useAgentRuns(id: string, page = 1) {
  return useQuery({
    queryKey: keys.agentRuns(id, page),
    queryFn: () => api<{ data: AgentRun[]; total: number; page: number; limit: number }>(`/agents/${id}/runs`, { query: { page, limit: 20 } }),
    enabled: !!id,
  });
}

/** An agent's conversations, most recently used first. */
export function useAgentConversations(id: string) {
  return useQuery({
    queryKey: keys.agentConversations(id),
    queryFn: async () => (await api<{ data: AgentConversation[] }>(`/agents/${id}/conversations`)).data,
    enabled: !!id,
  });
}

/**
 * One conversation with its runs, oldest first, and its live chat: mode, assignee, live rows, and
 * `activeHandoverId`, the open or taken handover that take, return, close and messages act on
 * (null when none).
 */
export function useAgentConversation(id: string, cid: string | null) {
  return useQuery({
    queryKey: keys.agentConversation(id, cid ?? ''),
    queryFn: () =>
      api<
        AgentConversation & {
          runs: AgentRun[];
          mode: LiveChatMode;
          assignee: { id: string; name: string } | null;
          activeHandoverId: string | null;
          liveMessages: LiveMessage[];
        }
      >(`/agents/${id}/conversations/${cid}`),
    enabled: !!id && !!cid,
  });
}

/** An agent's website-widget settings. */
export interface AgentEmbed {
  /** Null until the first save. */
  publicId: string | null;
  enabled: boolean;
  allowedDomains: string[];
  title: string;
  greeting: string;
  color: string;
  messagesPerHour: number;
  dailyBudgetUsd: number;
  spentTodayUsd: number;
  /** False when the widget's key was revoked or its daily budget deleted; the next save puts both back. */
  keyActive: boolean;
}

/** What a save sends; absent fields keep their saved value. */
export type AgentEmbedInput = Partial<Omit<AgentEmbed, 'publicId' | 'spentTodayUsd' | 'keyActive'>>;

/** An agent's website-widget settings (defaults before the first save). */
export function useAgentEmbed(id: string) {
  return useQuery({ queryKey: ['agents', 'embed', id], queryFn: () => api<AgentEmbed>(`/agents/${id}/embed`), enabled: !!id });
}

/** Save an agent's website-widget settings (editor+). */
export function useSaveAgentEmbed(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: AgentEmbedInput) => api<AgentEmbed>(`/agents/${id}/embed`, { method: 'PUT', body }),
    onSuccess: (data) => qc.setQueryData(['agents', 'embed', id], data),
  });
}

/** Delete a conversation (editor+). */
export function useDeleteConversation(agentId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (cid: string) => api<void>(`/agents/${agentId}/conversations/${cid}`, { method: 'DELETE' }),
    onSuccess: () => qc.invalidateQueries({ queryKey: keys.agentConversations(agentId) }),
  });
}

/**
 * Runs an agent and streams its step events. The request is refused with an
 * {@link ApiError} before any event when the run cannot start (a client tool, a missing
 * variable); after `run.started` every failure arrives as a `run.failed` event.
 *
 * @param agentId - Agent id.
 * @param body - The user's message, the prompt's variables, and either a conversation to
 *   continue or `newConversation`.
 * @param onEvent - Called once per event, in order.
 * @param signal - Aborts the stream; the run itself still finishes on the server.
 * @throws {ApiError} The run was refused before it started.
 */
export async function streamAgentRun(
  agentId: string,
  body: { message: string; variables?: Record<string, unknown>; conversationId?: string; newConversation?: boolean },
  onEvent: (e: AgentRunEvent) => void,
  signal?: AbortSignal,
): Promise<void> {
  const res = await fetch(`/api/v1/agents/${agentId}/runs`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-acrux-source': 'dashboard' },
    body: JSON.stringify({ ...body, stream: true }),
    credentials: 'same-origin',
    signal,
  });
  if (!res.ok || !res.body) throw await responseError(res, 'Run failed');
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  const parser = new SseFrameParser();
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    for (const frame of parser.push(decoder.decode(value, { stream: true }))) {
      onEvent({ ...(frame.data as object), type: frame.event } as AgentRunEvent);
    }
  }
}

/** One page of `GET /agents/:id/leads`. */
export interface AgentLeadsPage {
  data: AgentLead[];
  nextCursor: string | null;
  newCount: number;
}

/**
 * An agent's leads, newest first, 50 at a time: `fetchNextPage` loads the next older page
 * while `hasNextPage` is true. Every page carries how many leads are still `new`.
 */
export function useAgentLeads(id: string, status?: LeadStatus) {
  return useInfiniteQuery({
    queryKey: keys.agentLeads(id, status ?? 'all'),
    queryFn: ({ pageParam }) =>
      api<AgentLeadsPage>(`/agents/${id}/leads`, {
        query: { limit: 50, ...(status ? { status } : {}), ...(pageParam ? { cursor: pageParam } : {}) },
      }),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.nextCursor,
    enabled: !!id,
  });
}

/** Set a lead's status (editor+). */
export function useUpdateLead(agentId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, status }: { id: string; status: LeadStatus }) =>
      api<AgentLead>(`/agents/${agentId}/leads/${id}`, { method: 'PATCH', body: { status } }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['agents', 'leads', agentId] }),
  });
}

/** Delete a lead for good (editor+). */
export function useDeleteLead(agentId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api<void>(`/agents/${agentId}/leads/${id}`, { method: 'DELETE' }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['agents', 'leads', agentId] }),
  });
}
