import { AgentRunsRepository } from './agent-runs.repository';
import { AGENT_RUN_DEADLINE_MS } from './agent-runs.types';

/** How long past the run deadline a `running` row must be before it counts as abandoned. */
const ABANDON_MARGIN_MS = 10 * 60 * 1000;

/**
 * Fails agent runs that a dead process left `running`. A live run ends by its deadline,
 * so a row still running well past it can only belong to a process that crashed or was
 * restarted mid-run. Called from the worker's stale-run sweep.
 *
 * @param now - The instant to measure from. Injectable so a test can pick the cutoff.
 * @returns How many runs were failed.
 */
export async function reapStaleAgentRuns(now: Date = new Date()): Promise<number> {
  const cutoff = new Date(now.getTime() - AGENT_RUN_DEADLINE_MS - ABANDON_MARGIN_MS);
  return new AgentRunsRepository().failStaleRuns(cutoff, now, {
    code: 'AGENT_RUN_ABANDONED',
    message: 'The run stopped before it finished (the server restarted or crashed). Run it again.',
  });
}
