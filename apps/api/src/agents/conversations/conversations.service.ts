import type { AgentConversation } from '@prisma/client';
import { NotFoundError } from '../../shared/errors';
import { AgentsRepository } from '../agents.repository';
import { AgentRunsRepository } from '../runs/agent-runs.repository';
import { toRunDto, type AgentRunDto } from '../runs/agent-runs.types';
import { toConversationDto, type ConversationDto, type ConversationLiveDto } from './conversations.types';
import { HandoversService } from '../../live-chat/handovers/handovers.service';

/** An agent's conversations: list, read with their runs, and delete. Runs create them. */
export class ConversationsService {
  constructor(
    private readonly runs = new AgentRunsRepository(),
    private readonly agents = new AgentsRepository(),
    private readonly handovers = new HandoversService(),
  ) {}

  /**
   * @param teamId - Isolation boundary.
   * @param agentId - The agent.
   * @returns `{ data }`: the agent's active conversations, most recently used first (200 at most).
   * @throws {NotFoundError} The agent is absent, deleted or another team's.
   */
  async list(teamId: string, agentId: string): Promise<{ data: ConversationDto[] }> {
    await this.assertAgent(teamId, agentId);
    return { data: (await this.runs.listConversations(teamId, agentId)).map(({ hasLiveChat, ...c }) => toConversationDto(c, hasLiveChat)) };
  }

  /**
   * @param teamId - Isolation boundary.
   * @param agentId - The agent.
   * @param id - The conversation.
   * @returns The conversation, all its runs oldest first, and its live chat: mode, assignee, the
   *   open or taken handover's id, and every live row (the `no_one_available` events too, which
   *   the visitor never sees).
   * @throws {NotFoundError} The agent or the conversation is absent, deleted or another team's.
   */
  async get(teamId: string, agentId: string, id: string): Promise<ConversationDto & ConversationLiveDto & { runs: AgentRunDto[] }> {
    const conv = await this.load(teamId, agentId, id);
    const [runs, lines, assignee, hasLiveChat, activeHandoverId] = await Promise.all([
      this.runs.runsOfConversation(conv.id),
      this.handovers.dashboardLines(conv.id),
      this.runs.assigneeOf(conv.mode === 'human' ? conv.assignedUserId : null),
      this.runs.hasHandover(conv.id),
      this.handovers.activeHandoverId(conv.id),
    ]);
    return {
      ...toConversationDto(conv, hasLiveChat),
      mode: conv.mode,
      assignee,
      activeHandoverId,
      liveMessages: lines.map((l) => ({
        id: l.id,
        kind: l.kind,
        event: l.event,
        content: l.content,
        name: l.userName,
        createdAt: l.createdAt.toISOString(),
      })),
      runs: runs.map(toRunDto),
    };
  }

  /**
   * Soft-deletes the conversation; its runs, handovers and live chat messages stay in the
   * history. Its open or taken handover is then ended (`closed_by_member`), so no teammate keeps
   * answering a deleted conversation.
   *
   * @param teamId - Isolation boundary.
   * @param agentId - The agent.
   * @param id - The conversation.
   * @throws {NotFoundError} The agent or the conversation is absent, deleted or another team's.
   */
  async remove(teamId: string, agentId: string, id: string): Promise<void> {
    const conv = await this.load(teamId, agentId, id);
    await this.runs.softDeleteConversation(conv.id);
    await this.handovers.endForConversation(teamId, conv.id, 'closed_by_member');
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
