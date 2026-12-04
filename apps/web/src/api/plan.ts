import { useMutation, useQueryClient } from '@tanstack/react-query';
import type { MoveAssistantsInput, MoveAssistantsResult, PlanStatus } from './types';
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
 * (owner/admin). The prompts are left alone.
 *
 * @returns The mutation; on success the plan, models and agents are read again.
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
    },
  });
}
