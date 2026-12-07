import { useAgents } from '@/api';

/**
 * Whether any of the team's agents has live chat on. The header switch, the new chat cards and
 * the sidebar badge show only then, so a team that never turned it on sees none of them.
 *
 * @returns False while the agents load or fail to load.
 */
export function useLiveChatEnabled(): boolean {
  const agents = useAgents();
  return (agents.data ?? []).some((a) => a.liveChat);
}
