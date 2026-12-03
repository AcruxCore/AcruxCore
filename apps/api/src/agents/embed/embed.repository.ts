import { randomInt } from 'node:crypto';
import { Prisma, type AgentEmbed, type Budget, type VirtualKey } from '@prisma/client';
import prisma from '../../shared/db/client';
import { generateKey } from '../../gateway/keys/keys.crypto';
import { computeResetsAt } from '../../gateway/budgets/period';

const BASE62 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';

/** @returns A new public id: `emb_` + 24 base62 characters from a CSPRNG. */
export function newPublicId(): string {
  let s = 'emb_';
  for (let i = 0; i < 24; i++) s += BASE62[randomInt(BASE62.length)];
  return s;
}

/** An embed with the key and the daily budget its limits live on. */
export type EmbedWithKey = AgentEmbed & { virtualKey: VirtualKey | null; budget: Budget | null };

/** What a public request needs: the embed, its agent's state and its key. */
export type PublicEmbed = AgentEmbed & {
  agent: { id: string; teamId: string; name: string; deletedAt: Date | null };
  virtualKey: VirtualKey | null;
};

/** An owner/admin action a save without `mayManageKey` asked for: a new key (`key`) or a new cap (`cap`). */
export type EmbedRefusal = 'key' | 'cap';

/** What {@link EmbedRepository.save} needs. */
export interface SaveEmbedParams {
  teamId: string;
  agentId: string;
  /** Names the minted key (`Website widget: <name>`). */
  agentName: string;
  /** The acting user, recorded as the key's and budget's creator. */
  userId: string;
  fields: EmbedFields;
  /** Whether the user may mint the key, put back a deleted cap or change the cap (owner/admin). */
  mayManageKey: boolean;
}

/** The saved embed, or the owner/admin action that was refused (nothing written). */
export type SaveEmbedOutcome = { saved: EmbedWithKey } | { refused: EmbedRefusal };

/** The fields one save writes. */
export interface EmbedFields {
  enabled: boolean;
  allowedDomains: string[];
  title: string;
  greeting: string;
  color: string;
  messagesPerHour: number;
  dailyBudgetUsd: number;
}

/**
 * The only file that queries `agent_embeds`. A save also writes the embed's virtual key and
 * its `day` budget, in the same transaction, so an embed never points at a key without a cap.
 */
export class EmbedRepository {
  /**
   * @param teamId - The caller's team.
   * @param agentId - The agent.
   * @returns The agent's embed with its key and daily budget, or null before the first save.
   */
  async findByAgent(teamId: string, agentId: string): Promise<EmbedWithKey | null> {
    const row = await prisma.agentEmbed.findFirst({ where: { teamId, agentId }, include: { virtualKey: true } });
    if (!row) return null;
    return { ...row, budget: row.virtualKeyId ? await this.dayBudget(row.virtualKeyId) : null };
  }

  /**
   * @param publicId - The id the snippet names.
   * @returns The embed with its agent and key, or null when no embed has that id.
   */
  async findByPublicId(publicId: string): Promise<PublicEmbed | null> {
    return prisma.agentEmbed.findUnique({
      where: { publicId },
      include: { agent: { select: { id: true, teamId: true, name: true, deletedAt: true } }, virtualKey: true },
    });
  }

  /**
   * Creates or updates the embed. When the embed has no active key (first save, or the team
   * revoked it), a new key is minted with a secret nobody sees, and a `day` budget is put on
   * it. Otherwise the key's budget limit is updated.
   *
   * Minting a key, putting back a deleted cap and changing the cap are owner/admin actions,
   * like the key and budget routes. Without `mayManageKey` the save writes nothing and returns
   * `refused`; the check runs inside the locked transaction, so an admin's revoke that lands
   * just before cannot be undone by a save that checked earlier.
   *
   * @param p - Team, agent, the agent's name (for the key's name), the acting user, the fields,
   *   and whether the user may create the key or change its cap.
   * @returns The saved embed with its key and budget, or which owner/admin action was refused.
   */
  async save(p: SaveEmbedParams): Promise<SaveEmbedOutcome> {
    try {
      return await this.saveOnce(p);
    } catch (err) {
      // Two first saves at once: both found no row, and the second insert hit the unique
      // agent_id. Its transaction rolled back (key and budget included), and a retry now
      // finds the row the first save wrote and locks it.
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') return this.saveOnce(p);
      throw err;
    }
  }

  private async saveOnce(p: SaveEmbedParams): Promise<SaveEmbedOutcome> {
    const { fields } = p;
    const embedId = await prisma.$transaction(async (tx): Promise<string | { refused: EmbedRefusal }> => {
      // Serializes saves of an existing embed, so two saves after a revoke cannot each mint
      // a key and leave one active and unused.
      await tx.$queryRaw`SELECT id FROM agent_embeds WHERE agent_id = ${p.agentId}::uuid FOR UPDATE`;
      const existing = await tx.agentEmbed.findUnique({ where: { agentId: p.agentId }, include: { virtualKey: true } });
      let virtualKeyId = existing?.virtualKey && !existing.virtualKey.revokedAt ? existing.virtualKey.id : null;
      if (!virtualKeyId && !p.mayManageKey) return { refused: 'key' };
      if (virtualKeyId && !p.mayManageKey) {
        const cap = await tx.budget.findFirst({ where: { virtualKeyId, period: 'day' } });
        if (!cap) return { refused: 'key' };
        if (!cap.limitUsd.equals(new Prisma.Decimal(fields.dailyBudgetUsd))) return { refused: 'cap' };
      }
      if (!virtualKeyId) {
        const key = generateKey();
        const created = await tx.virtualKey.create({
          data: {
            teamId: p.teamId,
            name: `Website widget: ${p.agentName}`.slice(0, 100),
            keyHash: key.hash,
            keyLastFour: key.lastFour,
            createdBy: p.userId,
          },
        });
        virtualKeyId = created.id;
        await tx.budget.create({
          data: {
            teamId: p.teamId,
            virtualKeyId,
            period: 'day',
            limitUsd: new Prisma.Decimal(fields.dailyBudgetUsd),
            resetsAt: computeResetsAt('day', new Date()),
            createdBy: p.userId,
          },
        });
      } else {
        const updated = await tx.budget.updateMany({ where: { virtualKeyId, period: 'day' }, data: { limitUsd: new Prisma.Decimal(fields.dailyBudgetUsd) } });
        // The team deleted the widget's budget on the Budgets page: put the cap back.
        if (updated.count === 0) {
          await tx.budget.create({
            data: {
              teamId: p.teamId,
              virtualKeyId,
              period: 'day',
              limitUsd: new Prisma.Decimal(fields.dailyBudgetUsd),
              resetsAt: computeResetsAt('day', new Date()),
              createdBy: p.userId,
            },
          });
        }
      }
      const data = {
        enabled: fields.enabled,
        allowedDomains: fields.allowedDomains,
        title: fields.title,
        greeting: fields.greeting,
        color: fields.color,
        messagesPerHour: fields.messagesPerHour,
        virtualKeyId,
      };
      const saved = existing
        ? await tx.agentEmbed.update({ where: { id: existing.id }, data })
        : await tx.agentEmbed.create({ data: { ...data, teamId: p.teamId, agentId: p.agentId, publicId: newPublicId() } });
      return saved.id;
    });
    if (typeof embedId !== 'string') return embedId;
    const row = await prisma.agentEmbed.findUniqueOrThrow({ where: { id: embedId }, include: { virtualKey: true } });
    return { saved: { ...row, budget: row.virtualKeyId ? await this.dayBudget(row.virtualKeyId) : null } };
  }

  /**
   * @param virtualKeyId - The embed's key.
   * @returns The key's `day` budget (the daily cap), or null when the team deleted it.
   */
  async dayBudget(virtualKeyId: string): Promise<Budget | null> {
    return prisma.budget.findFirst({ where: { virtualKeyId, period: 'day' } });
  }
}
