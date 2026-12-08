import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { MoveAssistantsInput, MoveAssistantsResult, PlanStatus, TestChatModelResult, TestEmbeddingModelResult } from './types';
import { api } from './client';
import { keys } from './queryClient';

/**
 * Reads the team's plan, this server's free-plan limits and the team's usage. Every number the
 * dashboard shows about limits comes from here, so a self-hosted server shows its own values.
 *
 * @returns The plan; any signed-in member may read it.
 * @throws {ApiError} When the request fails (401 when signed out).
 */
export function getPlan(): Promise<PlanStatus> {
  return api<PlanStatus>('/plan');
}

/**
 * Moves every agent on the free chat model to a new chat model on the team's own key
 * (owner/admin), and every knowledge base on the free embedding model to an embedding model on
 * the key: on OpenRouter the same model, on any other key the typed `embeddingModel`, on which the
 * bases are indexed again. The prompts are left alone.
 *
 * @returns The mutation; on success the plan, models, agents and knowledge bases are read again.
 */
export function useMoveAssistants() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: MoveAssistantsInput) =>
      api<MoveAssistantsResult>('/plan/move-assistants', { method: 'POST', body }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: keys.plan });
      void qc.invalidateQueries({ queryKey: keys.models });
      void qc.invalidateQueries({ queryKey: ['agents'] });
      // The move re-points knowledge bases too, which ends their free limits.
      void qc.invalidateQueries({ queryKey: ['knowledge'] });
    },
  });
}

/**
 * Embeds one text through the team's own key with a typed model id (owner/admin), so the move
 * card can say whether it works and how long its vectors are. Makes no model.
 *
 * @returns The mutation; a provider failure resolves to `{ ok: false, error }`.
 */
export function useTestEmbeddingModel() {
  return useMutation({
    mutationFn: (body: { connectionId: string; upstreamModel: string }) =>
      api<TestEmbeddingModelResult>('/plan/test-embedding-model', { method: 'POST', body }),
  });
}

/**
 * Sends one chat message through the team's own key with a chat model id, so the move card can
 * show whether it answers before any assistant moves. Makes no model.
 *
 * @returns The mutation; a provider failure resolves to `{ ok: false, error }`.
 */
export function useTestChatModel() {
  return useMutation({
    mutationFn: (body: { connectionId: string; upstreamModel: string }) =>
      api<TestChatModelResult>('/plan/test-chat-model', { method: 'POST', body }),
  });
}
