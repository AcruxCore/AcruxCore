import type { AgentConversation } from '@prisma/client';
import { NotFoundError } from '../../shared/errors';
import { AgentsRepository } from '../agents.repository';
import { AgentRunsRepository } from '../runs/agent-runs.repository';
import { toRunDto, type AgentRunDto } from '../runs/agent-runs.types';
import { toConversationDto, type ConversationDto } from './conversations.types';

/** An agent's conversations: list, read with their runs, and delete. Runs create them. */
export class ConversationsService {
  constructor(
    private readonly runs = new AgentRunsRepository(),
    private readonly agents = new AgentsRepository(),
  ) {}

  /**
   * @param teamId - Isolation boundary.
   * @param agentId - The agent.
   * @returns `{ data }`: the agent's active conversations, most recently used first (200 at most).
   * @throws {NotFoundError} The agent is absent, deleted or another team's.
   */
  async list(teamId: string, agentId: string): Promise<{ data: ConversationDto[] }> {
    await this.assertAgent(teamId, agentId);
    return { data: (await this.runs.listConversations(teamId, agentId)).map(toConversationDto) };
  }

  /**
   * @param teamId - Isolation boundary.
   * @param agentId - The agent.
   * @param id - The conversation.
   * @returns The conversation and all its runs, oldest first.
   * @throws {NotFoundError} The agent or the conversation is absent, deleted or another team's.
   */
  async get(teamId: string, agentId: string, id: string): Promise<ConversationDto & { runs: AgentRunDto[] }> {
    const conv = await this.load(teamId, agentId, id);
    const runs = await this.runs.runsOfConversation(conv.id);
    return { ...toConversationDto(conv), runs: runs.map(toRunDto) };
  }

  /**
   * Soft-deletes the conversation; its runs stay in the run history.
   *
   * @param teamId - Isolation boundary.
   * @param agentId - The agent.
   * @param id - The conversation.
   * @throws {NotFoundError} The agent or the conversation is absent, deleted or another team's.
   */
  async remove(teamId: string, agentId: string, id: string): Promise<void> {
    const conv = await this.load(teamId, agentId, id);
    await this.runs.softDeleteConversation(conv.id);
  }

  private async assertAgent(teamId: string, id: string): Promise<void> {
    if (!(await this.agents.findById(teamId, id))) throw new NotFoundError('Agent not found.');
  }

  private async load(teamId: string, agentId: string, id: string): Promise<AgentConversation> {
    await this.assertAgent(teamId, agentId);
    const conv = await this.runs.findConversation(teamId, agentId, id);
    if (!conv) throw new NotFoundError('Conversation not found.');
    return conv;
  }
}
