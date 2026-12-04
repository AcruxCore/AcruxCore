import { MutationCache, QueryClient } from '@tanstack/react-query';
import { ApiError, type ApiQuery } from './client';

/**
 * Shared TanStack Query client.
 *
 * Auth/permission failures (401/403) and not-found (404) are not retried —
 * retrying them is pointless and slows the UI. Other failures retry once.
 *
 * Every successful mutation marks the getting-started status and the plan stale. Credentials,
 * models, personal keys, team keys and virtual keys all feed it, and wiring each of
 * those mutations by hand is how one gets missed. Only a mounted checklist or banner
 * refetches; elsewhere the call costs nothing.
 */
export const queryClient: QueryClient = new QueryClient({
  mutationCache: new MutationCache({
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: keys.onboarding });
      // A key, a model, an upload or a deleted base can each change the plan or its usage.
      void queryClient.invalidateQueries({ queryKey: keys.plan });
    },
  }),
  defaultOptions: {
    queries: {
      staleTime: 15_000,
      retry: (count, error) => {
        if (error instanceof ApiError && [401, 403, 404].includes(error.status)) {
          return false;
        }
        return count < 1;
      },
      refetchOnWindowFocus: false,
    },
  },
});

/** Centralized query-key factory so hooks and invalidations stay in sync. */
export const keys = {
  me: ['me'] as const,
  myTeams: ['my-teams'] as const,
  prompts: (search?: string, page?: number) =>
    ['prompts', { search: search ?? '', page: page ?? 1 }] as const,
  /**
   * Separate from {@link keys.prompts} so a picker's full-list query never shares a cache
   * entry with the list page's paginated one. Still under the `['prompts', …]` prefix, so
   * `qc.invalidateQueries({ queryKey: ['prompts'] })` (create/update/delete) refetches both.
   */
  allPrompts: ['prompts', 'all'] as const,
  prompt: (id: string) => ['prompt', id] as const,
  versions: (id: string) => ['versions', id] as const,
  version: (id: string, n: number) => ['version', id, n] as const,
  preview: (id: string, messages: unknown, variables: unknown) => ['preview', id, messages, variables] as const,
  aliases: (id: string) => ['aliases', id] as const,
  diff: (id: string, from: number, to: number) => ['diff', id, from, to] as const,
  audit: (id: string, page: number) => ['audit', id, page] as const,
  toolAudit: (id: string, page: number) => ['tool-audit', id, page] as const,
  teamAudit: (teamId: string, page: number, events: string[], actorId: string) =>
    ['team-audit', teamId, page, events.join(','), actorId] as const,
  teamAuditActors: (teamId: string) => ['team-audit-actors', teamId] as const,
  toolBindings: (promptId: string) => ['tool-bindings', promptId] as const,
  apiKeys: ['api-keys'] as const,
  onboarding: ['onboarding'] as const,
  plan: ['plan'] as const,
  teamKeys: (teamId: string) => ['team-keys', teamId] as const,
  members: (teamId: string) => ['members', teamId] as const,
  invites: (teamId: string) => ['invites', teamId] as const,
  // Gateway (Phase 2)
  connections: ['gateway-connections'] as const,
  models: ['gateway-models'] as const,
  connectionModels: (connectionId: string) => ['gateway-connection-models', connectionId] as const,
  // Sits under the `tools` prefix, so every tool mutation marks it stale too. That is
  // harmless (it refetches on next mount) and nobody chose it — but do not "fix" it by
  // narrowing `tools` below, which is what makes one invalidate reach the catalog, a
  // tool, its versions and a single version at once. Renaming this key instead is safe.
  toolAnalytics: ['tools', 'analytics'] as const,
  virtualKeys: ['gateway-keys'] as const,
  budgets: ['gateway-budgets'] as const,
  usage: (from: string, to: string, groupBy: string, vk?: string) =>
    ['gateway-usage', { from, to, groupBy, vk: vk ?? '' }] as const,
  gatewayRequests: (params: Record<string, string | number | undefined>) =>
    ['gateway-requests', params] as const,
  gatewayRequest: (id: string) => ['gateway-request', id] as const,
  // Observability / Tracing (T7)
  traces: (filters: ApiQuery) => ['traces', filters] as const,
  trace: (id: string) => ['trace', id] as const,
  traceAnalytics: (params: Record<string, string | undefined>) => ['traceAnalytics', params] as const,
  traceScores: (params: Record<string, string | undefined>) => ['traceScores', params] as const,
  sessions: (params: Record<string, string | number | undefined>) => ['sessions', params] as const,
  session: (id: string) => ['session', id] as const,
  promptVersionTraces: (promptId: string, n: number, page: number) =>
    ['promptVersionTraces', promptId, n, page] as const,
  traceSettings: ['traceSettings'] as const,
  notificationPreferences: ['notificationPreferences'] as const,
  traceFacets: ['traceFacets'] as const,
  traceFacetValues: (key: string) => ['traceFacetValues', key] as const,
  feedbackSummary: (params: Record<string, string | undefined>) => ['feedbackSummary', params] as const,
  feedbackFeed: (query: unknown) => ['feedbackFeed', query] as const,
  savedViews: (surface: string) => ['savedViews', surface] as const,
  // Evaluations: datasets (E2)
  datasets: ['datasets'] as const,
  dataset: (id: string) => ['dataset', id] as const,
  // Evaluations: experiments (E3)
  experiments: ['experiments'] as const,
  experiment: (id: string) => ['experiment', id] as const,
  // Evaluations: runs + report + cell drill-down (E3/E5/E6)
  runs: (filters: ApiQuery) => ['runs', filters] as const,
  run: (id: string) => ['run', id] as const,
  runReport: (id: string) => ['runReport', id] as const,
  runCell: (id: string, cellKey: string) => ['runCell', id, cellKey] as const,
  runCompare: (id: string, baseCell: string, targetRunId: string, targetCell: string) =>
    ['runCompare', id, baseCell, targetRunId, targetCell] as const,
  // Evaluations: optimize + promote-review (E7)
  runCandidate: (id: string, candidateId: string) => ['runCandidate', id, candidateId] as const,
  // Tool Catalog (TC1-TC5)
  tools: ['tools'] as const,
  tool: (id: string) => ['tools', id] as const,
  toolVersions: (id: string) => ['tools', id, 'versions'] as const,
  toolVersion: (id: string, versionNumber: number) => ['tools', id, 'versions', versionNumber] as const,
  // Secrets (TC4)
  secrets: ['secrets'] as const,
  // Knowledge bases + agents (phase 6). Every knowledge key starts with 'knowledge', so one
  // invalidate of ['knowledge'] refreshes lists, details and documents after any write.
  knowledgeBases: ['knowledge', 'list'] as const,
  knowledgeBase: (id: string) => ['knowledge', 'base', id] as const,
  knowledgeDocuments: (id: string) => ['knowledge', 'documents', id] as const,
  knowledgeSitemap: (id: string) => ['knowledge', 'sitemap', id] as const,
  knowledgeDocument: (id: string, docId: string) => ['knowledge', 'document', id, docId] as const,
  knowledgeChunks: (id: string, docId: string) => ['knowledge', 'chunks', id, docId] as const,
  knowledgeRows: (id: string, docId: string, offset: number) => ['knowledge', 'rows', id, docId, offset] as const,
  agents: ['agents', 'list'] as const,
  agent: (id: string) => ['agents', 'detail', id] as const,
  agentRuns: (id: string, page: number) => ['agents', 'runs', id, page] as const,
  agentConversations: (id: string) => ['agents', 'conversations', id] as const,
  agentLeads: (id: string, status: string) => ['agents', 'leads', id, status] as const,
  agentConversation: (id: string, cid: string) => ['agents', 'conversation', id, cid] as const,
  // Online Evaluation Rules
  evalRules: ['eval-rules'] as const,
  evalRule: (id: string) => ['eval-rules', id] as const,
  evalRuleScores: (id: string, query: ApiQuery) => ['eval-rules', id, 'scores', query] as const,
};
