import { NotFoundError } from '../../shared/errors';
import { AgentsRepository } from '../agents.repository';
import { AgentRunsRepository } from './agent-runs.repository';
import { toRunDto, type AgentRunDto } from './agent-runs.types';

/** Reads an agent's run history. Running an agent is {@link AgentRunner}'s job. */
export class AgentRunsService {
  constructor(
    private readonly runs = new AgentRunsRepository(),
    private readonly agents = new AgentsRepository(),
  ) {}

  /**
   * @param teamId - Isolation boundary.
   * @param agentId - The agent.
   * @param page - 1-based page number.
   * @param limit - Runs per page.
   * @returns One page of the agent's runs, newest first, with the total and the paging echoed.
   * @throws {NotFoundError} The agent is absent, deleted or another team's.
   */
  async list(
    teamId: string,
    agentId: string,
    page: number,
    limit: number,
  ): Promise<{ data: AgentRunDto[]; total: number; page: number; limit: number }> {
    if (!(await this.agents.findById(teamId, agentId))) throw new NotFoundError('Agent not found.');
    const { rows, total } = await this.runs.listRuns(teamId, agentId, page, limit);
    return { data: rows.map(toRunDto), total, page, limit };
  }

  /**
   * @param teamId - Isolation boundary.
   * @param agentId - The agent the run must belong to.
   * @param runId - The run.
   * @returns The run with its steps.
   * @throws {NotFoundError} The run is absent, another agent's or another team's.
   */
  async get(teamId: string, agentId: string, runId: string): Promise<AgentRunDto> {
    const row = await this.runs.findRun(teamId, agentId, runId);
    if (!row) throw new NotFoundError('Run not found.');
    return toRunDto(row);
  }
}
