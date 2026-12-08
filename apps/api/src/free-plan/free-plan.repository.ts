import { Prisma } from '@prisma/client';
import type { GatewayModelKind } from '@prisma/client';
import prisma from '../shared/db/client';
import { HOLDS_ALLOWANCE } from './holds-allowance';

/** Content a team holds, counted for the free plan's content limits. */
export interface ContentCounts {
  /** Sitemap and pushed pages in active bases that hold allowance (see `holdsAllowance`). */
  websitePages: number;
  /** Uploaded documents in active documents bases that hold allowance. */
  documents: number;
  /** Tables in active tables bases (one per CSV file or XLSX sheet). */
  spreadsheetFiles: number;
  /** Total `size_bytes` of those tables. */
  spreadsheetBytes: number;
}

/** One managed model as {@link FreePlanRepository.upsertManagedRows} writes it. */
export interface ManagedModelSpec {
  kind: Extract<GatewayModelKind, 'chat' | 'embedding'>;
  /** The public name it is given on first creation; `-2`, `-3`… when the team already uses it. */
  publicName: string;
  upstreamModel: string;
  /** Whether a changed `upstreamModel` is written to an existing row (never for embeddings). */
  followUpstream: boolean;
  inputPricePerM: number;
  outputPricePerM: number | null;
}

/** Everything {@link FreePlanRepository.upsertManagedRows} needs to seed one team. */
export interface ManagedRowsSpec {
  teamId: string;
  /** The team owner's user id, written as `created_by` (a required foreign key). */
  createdBy: string;
  /** The connection's display label. */
  label: string;
  /** Shown in place of the last four characters of a key, since none is stored. */
  keyLastFour: string;
  /** Written to `config.base_url` and refreshed on every call, so a changed env value applies. */
  baseUrl: string;
  models: ManagedModelSpec[];
}

/**
 * Data access for the free plan: usage counts, the team's own verified connection, and the
 * managed rows. The only file in this domain that queries the database.
 */
export class FreePlanRepository {
  /**
   * Counts the team's answers on the provided chat model since `since`.
   *
   * @param teamId - The team.
   * @param since - Start of the window, inclusive (the UTC month start).
   * @returns The number of agent runs marked `free_model`.
   */
  async countFreeAnswersSince(teamId: string, since: Date): Promise<number> {
    return prisma.agentRun.count({ where: { teamId, freeModel: true, startedAt: { gte: since } } });
  }

  /**
   * The team's active agents whose runs use a provided (managed) chat model: the agent's own
   * model, or, when the agent has none, the default model of the prompt version its alias
   * points to. This is the same rule a run uses to pick its model.
   *
   * @param teamId - The team.
   * @returns Their ids, oldest first; empty when none.
   */
  async findAgentIdsOnFreeModel(teamId: string): Promise<string[]> {
    const rows = await prisma.$queryRaw<{ id: string }[]>(Prisma.sql`
      SELECT a.id
      FROM agents a
      LEFT JOIN gateway_models am ON am.id = a.model_id
      LEFT JOIN prompt_aliases pa ON pa.prompt_id = a.prompt_id AND pa.alias = a.prompt_alias
      LEFT JOIN prompt_versions pv ON pv.id = pa.version_id
      LEFT JOIN gateway_models pm ON pm.id = pv.model_id
      WHERE a.team_id = ${teamId}::uuid
        AND a.deleted_at IS NULL
        AND (
          (am.managed AND am.kind = 'chat')
          OR (a.model_id IS NULL AND pm.managed AND pm.kind = 'chat')
        )
      ORDER BY a.created_at ASC`);
    return rows.map((r) => r.id);
  }

  /**
   * @param teamId - The team.
   * @param prefix - The start of the names wanted.
   * @returns Every public name of the team's models that starts with `prefix`.
   */
  async findModelNamesStartingWith(teamId: string, prefix: string): Promise<Set<string>> {
    const rows = await prisma.gatewayModel.findMany({
      where: { teamId, publicName: { startsWith: prefix } },
      select: { publicName: true },
    });
    return new Set(rows.map((r) => r.publicName));
  }

  /**
   * @param teamId - The team.
   * @returns Ids of the team's active bases that embed on the provided (managed) model, oldest first.
   */
  async findBaseIdsOnFreeModel(teamId: string): Promise<string[]> {
    const rows = await prisma.knowledgeBase.findMany({
      where: { teamId, deletedAt: null, embeddingModel: { managed: true } },
      select: { id: true },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    return rows.map((r) => r.id);
  }

  /**
   * @param teamId - The team.
   * @returns The team's provided embedding model: its provider id and prices; null when it has none.
   */
  async findManagedEmbeddingModel(
    teamId: string,
  ): Promise<{ upstreamModel: string; inputPricePerM: number | null; outputPricePerM: number | null } | null> {
    const row = await prisma.gatewayModel.findFirst({
      where: { teamId, managed: true, kind: 'embedding' },
      select: { upstreamModel: true, inputPricePerM: true, outputPricePerM: true },
    });
    if (!row) return null;
    const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));
    return { upstreamModel: row.upstreamModel, inputPricePerM: num(row.inputPricePerM), outputPricePerM: num(row.outputPricePerM) };
  }

  /**
   * Moves agents and bases in one transaction, so a failure leaves both where they were. Prompts
   * are left alone. Without `bases.dimensions` a base keeps its dimensions and chunks: the caller
   * moves it only to a model that makes the same vectors. With it, the base is re-indexed: it
   * takes the new size, its chunks are deleted and every document is set back to `pending` with
   * no chunks, so a query embedded on the new model never meets an old vector.
   *
   * @param teamId - The team; rows of another team are not touched.
   * @param agents - Agents to set on `chatModelId`; skipped when null.
   * @param bases - Bases to set on `embeddingModelId`, with the new model's vector size when they
   *   are re-indexed; skipped when null.
   * @returns The documents to queue for the ingest job, oldest first; empty unless re-indexing.
   */
  async moveToOwnModels(
    teamId: string,
    agents: { ids: string[]; chatModelId: string } | null,
    bases: { ids: string[]; embeddingModelId: string; dimensions?: number } | null,
  ): Promise<string[]> {
    return prisma.$transaction(async (tx) => {
      if (agents) {
        await tx.agent.updateMany({ where: { teamId, id: { in: agents.ids }, deletedAt: null }, data: { modelId: agents.chatModelId } });
      }
      if (!bases) return [];
      const where = { teamId, id: { in: bases.ids }, deletedAt: null };
      if (bases.dimensions === undefined) {
        await tx.knowledgeBase.updateMany({ where, data: { embeddingModelId: bases.embeddingModelId } });
        return [];
      }
      await tx.knowledgeBase.updateMany({ where, data: { embeddingModelId: bases.embeddingModelId, dimensions: bases.dimensions } });
      const docWhere = { teamId, knowledgeBaseId: { in: bases.ids } };
      await tx.knowledgeChunk.deleteMany({ where: docWhere });
      await tx.knowledgeDocument.updateMany({ where: docWhere, data: { status: 'pending', error: null, chunkCount: 0 } });
      const docs = await tx.knowledgeDocument.findMany({ where: docWhere, select: { id: true }, orderBy: { createdAt: 'asc' } });
      return docs.map((d) => d.id);
    });
  }

  /**
   * @param teamId - The team.
   * @returns The team's name, for emails; null when the team is gone.
   */
  async findTeamName(teamId: string): Promise<string | null> {
    const row = await prisma.team.findUnique({ where: { id: teamId }, select: { name: true } });
    return row?.name ?? null;
  }

  /**
   * Counts the team's content in active (not soft-deleted) bases. Pages and documents count only
   * in bases whose embedding model is the free (managed) one: a base on the team's own model has
   * no limit, so its content uses none of the pool (FAQ Q27). A deleted base no longer
   * counts, so deleting one frees its share. A page or document that failed with no chunks (a
   * fetch error, a PDF over the page cap) holds no allowance; one indexed earlier that failed a
   * refresh keeps its chunks and still counts (see `holdsAllowance`). Pending ones count,
   * so a crawl cannot queue past the limit before they are indexed.
   *
   * @param teamId - The team.
   * @returns Website pages, uploaded documents, and tables with their total size.
   */
  async countContent(teamId: string): Promise<ContentCounts> {
    const active = { deletedAt: null };
    const [websitePages, documents, tables] = await Promise.all([
      prisma.knowledgeDocument.count({
        where: { teamId, source: { in: ['sitemap', 'push'] }, ...HOLDS_ALLOWANCE, knowledgeBase: { ...active, embeddingModel: { managed: true } } },
      }),
      prisma.knowledgeDocument.count({
        where: { teamId, source: 'upload', ...HOLDS_ALLOWANCE, knowledgeBase: { ...active, kind: 'documents', embeddingModel: { managed: true } } },
      }),
      prisma.knowledgeDocument.aggregate({
        where: { teamId, knowledgeBase: { ...active, kind: 'tables' } },
        _count: { _all: true },
        _sum: { sizeBytes: true },
      }),
    ]);
    return {
      websitePages,
      documents,
      spreadsheetFiles: tables._count._all,
      spreadsheetBytes: tables._sum.sizeBytes ?? 0,
    };
  }

  /**
   * @param teamId - The team; a base of another team reads as not on the free model.
   * @param knowledgeBaseId - The base.
   * @returns True when the base is active and embeds on the free (managed) model.
   */
  async isBaseOnFreeModel(teamId: string, knowledgeBaseId: string): Promise<boolean> {
    const n = await prisma.knowledgeBase.count({
      where: { id: knowledgeBaseId, teamId, deletedAt: null, embeddingModel: { managed: true } },
    });
    return n > 0;
  }

  /**
   * @param teamId - The team.
   * @returns How many of its active bases embed on the free (managed) model. Tables bases have no
   *   embedding model, so they never count.
   */
  async countBasesOnFreeModel(teamId: string): Promise<number> {
    return prisma.knowledgeBase.count({ where: { teamId, deletedAt: null, embeddingModel: { managed: true } } });
  }

  /**
   * The team's own connection that has passed a real call, the one that lifts the free plan's
   * limits. The managed connection never counts, and neither does an unverified one.
   *
   * @param teamId - The team.
   * @returns The earliest-verified such connection, or null when there is none.
   */
  async findOwnVerifiedConnection(
    teamId: string,
  ): Promise<{ id: string; provider: string; label: string } | null> {
    return prisma.providerConnection.findFirst({
      where: { teamId, managed: false, verifiedAt: { not: null } },
      orderBy: { verifiedAt: 'asc' },
      select: { id: true, provider: true, label: true },
    });
  }

  /**
   * The team's owner: the earliest member with the `owner` role.
   *
   * @param teamId - The team.
   * @returns The owner's user id, or null when the team has no owner (it was deleted meanwhile).
   */
  async findOwnerUserId(teamId: string): Promise<string | null> {
    const row = await prisma.teamMember.findFirst({
      where: { teamId, role: 'owner' },
      orderBy: { createdAt: 'asc' },
      select: { userId: true },
    });
    return row?.userId ?? null;
  }

  /**
   * Creates or refreshes the team's managed connection and models, in one transaction under a
   * per-team advisory lock, so two page loads at once cannot create two of each (there is no
   * unique column to lean on: "one managed connection per team" is a rule about a flag).
   *
   * An existing connection gets the current base URL. An existing model of a kind gets the
   * current upstream model only when its spec says `followUpstream`; its name, prices and
   * credential are left alone. A missing model is created under the first free public name.
   *
   * @param spec - The team, the owner to record as creator, and the rows to ensure.
   */
  async upsertManagedRows(spec: ManagedRowsSpec): Promise<void> {
    await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`free-plan:${spec.teamId}`}, 0))`;

      let conn = await tx.providerConnection.findFirst({
        where: { teamId: spec.teamId, managed: true },
        orderBy: { createdAt: 'asc' },
      });
      if (!conn) {
        conn = await tx.providerConnection.create({
          data: {
            teamId: spec.teamId,
            provider: 'openai_compatible',
            label: spec.label,
            secretCiphertext: null,
            keyLastFour: spec.keyLastFour,
            config: { base_url: spec.baseUrl },
            managed: true,
            createdBy: spec.createdBy,
          },
        });
      } else {
        const config = (conn.config ?? {}) as Record<string, unknown>;
        if (config['base_url'] !== spec.baseUrl) {
          await tx.providerConnection.update({
            where: { id: conn.id },
            data: { config: { ...config, base_url: spec.baseUrl } as Prisma.InputJsonValue, updatedAt: new Date() },
          });
        }
      }

      for (const m of spec.models) {
        const existing = await tx.gatewayModel.findFirst({
          where: { teamId: spec.teamId, managed: true, kind: m.kind },
          orderBy: { createdAt: 'asc' },
        });
        if (existing) {
          if (m.followUpstream && existing.upstreamModel !== m.upstreamModel) {
            await tx.gatewayModel.update({
              where: { id: existing.id },
              data: { upstreamModel: m.upstreamModel, updatedAt: new Date() },
            });
          }
          continue;
        }
        const taken = new Set(
          (
            await tx.gatewayModel.findMany({
              where: { teamId: spec.teamId, publicName: { startsWith: m.publicName } },
              select: { publicName: true },
            })
          ).map((r) => r.publicName),
        );
        let publicName = m.publicName;
        for (let n = 2; taken.has(publicName); n++) publicName = `${m.publicName}-${n}`;
        await tx.gatewayModel.create({
          data: {
            teamId: spec.teamId,
            publicName,
            upstreamModel: m.upstreamModel,
            credentialId: conn.id,
            kind: m.kind,
            inputPricePerM: new Prisma.Decimal(m.inputPricePerM),
            outputPricePerM: m.outputPricePerM === null ? null : new Prisma.Decimal(m.outputPricePerM),
            managed: true,
            createdBy: spec.createdBy,
          },
        });
      }
    });
  }
}
