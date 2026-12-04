import { Prisma, type GatewayModelKind } from '@prisma/client';
import prisma from '../shared/db/client';
import type { AgentWithRelations, KnowledgeBaseRef } from './agents.types';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The partial unique index on (team_id, name) of active agents. */
const NAME_INDEX = 'uq_agents_team_name';

/** Whether `err` is a write refused by {@link NAME_INDEX}: another active agent of the team holds the name. */
function isNameClash(err: unknown): boolean {
  if (!(err instanceof Prisma.PrismaClientKnownRequestError) || err.code !== 'P2002') return false;
  const target = err.meta?.target;
  return Array.isArray(target) ? target.includes('name') : String(target).includes(NAME_INDEX);
}

const include = {
  prompt: { select: { name: true } },
  model: { select: { publicName: true } },
  knowledgeBases: {
    include: {
      knowledgeBase: { select: { id: true, name: true, description: true, kind: true, deletedAt: true } },
      deciderModel: { select: { publicName: true } },
      rerankModel: { select: { publicName: true } },
    },
    orderBy: { position: 'asc' },
  },
} satisfies Prisma.AgentInclude;

/** The only file that queries the `agents` and `agent_knowledge_bases` tables. */
export class AgentsRepository {
  /**
   * @param teamId - Isolation boundary.
   * @param id - Agent id.
   * @returns The active agent, or null.
   */
  async findById(teamId: string, id: string): Promise<AgentWithRelations | null> {
    return prisma.agent.findFirst({ where: { id, teamId, deletedAt: null }, include });
  }

  /**
   * @param teamId - Isolation boundary.
   * @param ref - An agent id, or the exact name of an active agent.
   * @returns The agent, or null.
   */
  async findByRef(teamId: string, ref: string): Promise<AgentWithRelations | null> {
    if (UUID_RE.test(ref)) {
      const byId = await this.findById(teamId, ref);
      if (byId) return byId;
    }
    return prisma.agent.findFirst({ where: { teamId, name: ref, deletedAt: null }, include });
  }

  /**
   * @param teamId - Isolation boundary.
   * @returns Active agents, newest first.
   */
  async list(teamId: string): Promise<AgentWithRelations[]> {
    return prisma.agent.findMany({ where: { teamId, deletedAt: null }, include, orderBy: { createdAt: 'desc' } });
  }

  /** @returns The active agent with this name, or null. */
  async findActiveByName(teamId: string, name: string): Promise<{ id: string } | null> {
    return prisma.agent.findFirst({ where: { teamId, name, deletedAt: null }, select: { id: true } });
  }

  /**
   * Creates the agent and its knowledge-base links in one transaction.
   *
   * @param data - Agent fields.
   * @param kbs - Links in display order.
   * @returns The new agent with relations, or null when another active agent of the team
   *   already has the name (a concurrent create can pass the service's own check).
   */
  async create(
    data: Prisma.AgentUncheckedCreateInput,
    kbs: KnowledgeBaseRef[],
  ): Promise<AgentWithRelations | null> {
    try {
      return await prisma.agent.create({
        data: { ...data, knowledgeBases: { create: kbs.map((k, position) => ({ ...k, position })) } },
        include,
      });
    } catch (err) {
      if (isNameClash(err)) return null;
      throw err;
    }
  }

  /**
   * Updates fields and, when `kbs` is given, replaces the links. A change to the links alone
   * still moves `updatedAt`: Prisma's `@updatedAt` only fires when the agent row itself is
   * written, so it is set here.
   *
   * @param id - Agent id (already checked to be the caller's).
   * @param data - Agent fields to change; may be empty.
   * @param kbs - The new links in display order; omit to keep the current ones.
   * @returns False, with nothing changed, when the new name is another active agent's (a
   *   concurrent rename can pass the service's own check); else true.
   */
  async update(
    id: string,
    data: Prisma.AgentUncheckedUpdateInput,
    kbs?: KnowledgeBaseRef[],
  ): Promise<boolean> {
    try {
      await prisma.$transaction(async (tx) => {
        await tx.agent.update({ where: { id }, data: kbs ? { ...data, updatedAt: new Date() } : data });
        if (kbs) {
          await tx.agentKnowledgeBase.deleteMany({ where: { agentId: id } });
          await tx.agentKnowledgeBase.createMany({ data: kbs.map((k, position) => ({ ...k, agentId: id, position })) });
        }
      });
      return true;
    } catch (err) {
      if (isNameClash(err)) return false;
      throw err;
    }
  }

  /** Soft-deletes the agent; its runs and conversations stay for history, its leads are deleted. */
  async softDelete(id: string): Promise<void> {
    // Leads hold visitors' contact details, so they go for good with their agent. The agent
    // row is updated first: its row lock makes a lead save still under way finish before the
    // leads are deleted (and go with them), and any later save sees `deleted_at` and is refused.
    await prisma.$transaction([
      prisma.agent.update({ where: { id }, data: { deletedAt: new Date() } }),
      prisma.agentLead.deleteMany({ where: { agentId: id } }),
    ]);
  }

  /** @returns The active prompt, or null when absent or another team's. */
  async findPrompt(teamId: string, promptId: string): Promise<{ id: string; name: string } | null> {
    return prisma.prompt.findFirst({ where: { id: promptId, teamId, deletedAt: null }, select: { id: true, name: true } });
  }

  /** @returns Whether the prompt has this alias. */
  async aliasExists(promptId: string, alias: string): Promise<boolean> {
    return (await prisma.promptAlias.count({ where: { promptId, alias } })) > 0;
  }

  /** @returns The model's public name and kind, or null when it is not one of this team's. */
  async findModel(teamId: string, modelId: string): Promise<{ publicName: string; kind: GatewayModelKind } | null> {
    return prisma.gatewayModel.findFirst({ where: { id: modelId, teamId }, select: { publicName: true, kind: true } });
  }
}
