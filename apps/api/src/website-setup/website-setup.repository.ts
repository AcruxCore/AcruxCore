import type { GatewayModelKind } from '@prisma/client';
import prisma from '../shared/db/client';

/** A model the setup may build on: its id and whether it is one of the free plan's own. */
export interface SetupModel {
  id: string;
  publicName: string;
  managed: boolean;
}

/** The reads the website setup makes before it creates anything. */
export class WebsiteSetupRepository {
  /**
   * The model of a kind the setup builds on: the team's managed (free plan) model when one exists
   * and `includeManaged` is set, else the team's oldest model of that kind.
   *
   * @param teamId - The team.
   * @param kind - `chat` for the agent, `embedding` for the knowledge base.
   * @param includeManaged - False when the server provides no free models: a managed row left from
   *   before the platform key was removed cannot answer, so it is skipped.
   * @returns The model, or null when the team has none of that kind.
   */
  async findModel(teamId: string, kind: GatewayModelKind, includeManaged: boolean): Promise<SetupModel | null> {
    const select = { id: true, publicName: true, managed: true } as const;
    if (includeManaged) {
      const managed = await prisma.gatewayModel.findFirst({ where: { teamId, kind, managed: true }, select, orderBy: { createdAt: 'asc' } });
      if (managed) return managed;
    }
    return prisma.gatewayModel.findFirst({
      where: { teamId, kind, managed: false },
      select,
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
  }

  /**
   * Whether every one of the names is free: no active knowledge base has `baseName`, and no
   * active prompt or agent has `assistantName`.
   *
   * @param teamId - The team.
   * @param baseName - The knowledge base's name.
   * @param assistantName - The prompt's and the agent's name.
   * @returns True when all three are free.
   */
  async namesFree(teamId: string, baseName: string, assistantName: string): Promise<boolean> {
    const [base, prompt, agent] = await Promise.all([
      prisma.knowledgeBase.count({ where: { teamId, name: baseName, deletedAt: null } }),
      prisma.prompt.count({ where: { teamId, name: assistantName, deletedAt: null } }),
      prisma.agent.count({ where: { teamId, name: assistantName, deletedAt: null } }),
    ]);
    return base + prompt + agent === 0;
  }
}
