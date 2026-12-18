import { fromRow, sqlPool } from '../../shared/db/sql';
import type { GatewayModelFallback, ProviderConnection } from '@prisma/client';
import { Prisma } from '@prisma/client';
import type { GatewayModel, GatewayModelKind } from '@prisma/client';
import prisma from '../../shared/db/client';

/** A team model row (priced or not) plus the provider of the connection that serves it. */
export type GatewayModelWithProvider = GatewayModel & { credential: { provider: string } };

/** Include shape used everywhere: bound credential + ordered fallbacks (each with its own credential). */
const modelInclude = {
  credential: true,
  fallbacks: {
    orderBy: { position: 'asc' },
    include: { fallbackModel: { include: { credential: true } } },
  },
} satisfies Prisma.GatewayModelInclude;

/** A gateway_models row with its credential and ordered fallbacks (each fallback's credential included). */
export type GatewayModelWithRelations = Prisma.GatewayModelGetPayload<{ include: typeof modelInclude }>;

/**
 * Whether `err` is a write refused by the `(team_id, public_name)` unique index: another
 * model of the team already has the name.
 *
 * @param err - Anything a Prisma write threw.
 * @returns `true` only for that clash; any other unique violation is a different fault.
 */
function isPublicNameClash(err: unknown): boolean {
  if (!(err instanceof Prisma.PrismaClientKnownRequestError) || err.code !== 'P2002') return false;
  const target = err.meta?.target;
  return Array.isArray(target) ? target.includes('public_name') : String(target).includes('public_name');
}

/**
 * Data access for `gateway_models` and its ordered fallback join. The only file
 * in this domain that touches Prisma. Every query is team-scoped.
 */
export class ModelsRepository {
  /**
   * Inserts a model and its ordered fallback rows in one transaction.
   *
   * @param params - Model fields plus an ordered `fallbackModelIds` list (may be empty).
   * @returns The created row with credential + fallbacks, or `null` when the team already has
   *   a model named `params.publicName` (nothing is written). The index decides, not a lookup
   *   first, so two creates racing for one name cannot both succeed.
   */
  async create(params: {
    teamId: string;
    publicName: string;
    upstreamModel: string;
    credentialId: string;
    inputPricePerM: Prisma.Decimal | null;
    outputPricePerM: Prisma.Decimal | null;
    cachedInputPricePerM: Prisma.Decimal | null;
    searchPricePerK: Prisma.Decimal | null;
    kind: GatewayModelKind;
    createdBy: string;
    fallbackModelIds: string[];
  }): Promise<GatewayModelWithRelations | null> {
    try {
      return await this.insert(params);
    } catch (err) {
      if (isPublicNameClash(err)) return null;
      throw err;
    }
  }

  /** The transaction behind {@link create}; a name clash propagates as Prisma's P2002. */
  private insert(params: Parameters<ModelsRepository['create']>[0]): Promise<GatewayModelWithRelations> {
    return prisma.$transaction(async (tx) => {
      const created = await tx.gatewayModel.create({
        data: {
          teamId: params.teamId,
          publicName: params.publicName,
          upstreamModel: params.upstreamModel,
          credentialId: params.credentialId,
          inputPricePerM: params.inputPricePerM,
          outputPricePerM: params.outputPricePerM,
          cachedInputPricePerM: params.cachedInputPricePerM,
          searchPricePerK: params.searchPricePerK,
          kind: params.kind,
          createdBy: params.createdBy,
        },
      });
      await this.writeFallbacks(tx, created.id, params.fallbackModelIds);
      return tx.gatewayModel.findUniqueOrThrow({ where: { id: created.id }, include: modelInclude });
    });
  }

  /**
   * Lists a team's models, newest first, with credential + fallbacks.
   *
   * @param teamId - The current team's UUID.
   * @param kind - When given, only models of this kind.
   */
  async listByTeam(teamId: string, kind?: GatewayModelKind): Promise<GatewayModelWithRelations[]> {
    return prisma.gatewayModel.findMany({
      where: { teamId, ...(kind ? { kind } : {}) },
      orderBy: { createdAt: 'desc' },
      include: modelInclude,
    });
  }

  /**
   * Finds one model by id, scoped to the team. Returns undefined if missing or
   * in another team (so callers surface 404, not 403).
   *
   * @param id - Model UUID.
   * @param teamId - Isolation boundary.
   */
  async findByIdForTeam(id: string, teamId: string): Promise<GatewayModelWithRelations | undefined> {
    const row = await prisma.gatewayModel.findFirst({ where: { id, teamId }, include: modelInclude });
    return row ?? undefined;
  }

  /**
   * Routing lookup: finds a team's model by public name, with its credential and
   * ordered fallbacks (each fallback's credential loaded so it can be called).
   *
   * @param teamId - The team's UUID.
   * @param publicName - The requested `model` string.
   */
  async findByPublicName(
    teamId: string,
    publicName: string,
  ): Promise<GatewayModelWithRelations | undefined> {
    const { rows } = await sqlPool.query(
      `SELECT row_to_json(m) AS m, row_to_json(c) AS c,
         COALESCE((SELECT json_agg(json_build_object('f', row_to_json(f), 'fm', row_to_json(fm), 'fc', row_to_json(fc)) ORDER BY f.position)
                   FROM gateway_model_fallbacks f
                   JOIN gateway_models fm ON fm.id = f.fallback_model_id
                   JOIN provider_connections fc ON fc.id = fm.credential_id
                   WHERE f.model_id = m.id), '[]') AS fbs
       FROM gateway_models m JOIN provider_connections c ON c.id = m.credential_id
       WHERE m.team_id = $1 AND m.public_name = $2 LIMIT 1`,
      [teamId, publicName],
    );
    const r = rows[0] as { m: Record<string, unknown>; c: Record<string, unknown>; fbs: Array<Record<string, Record<string, unknown>>> } | undefined;
    if (!r) return undefined;
    return {
      ...fromRow<GatewayModel>('GatewayModel', r.m),
      credential: fromRow<ProviderConnection>('ProviderConnection', r.c),
      fallbacks: r.fbs.map((x) => ({
        ...fromRow<GatewayModelFallback>('GatewayModelFallback', x.f),
        fallbackModel: {
          ...fromRow<GatewayModel>('GatewayModel', x.fm),
          credential: fromRow<ProviderConnection>('ProviderConnection', x.fc),
        },
      })),
    };
  }

  /**
   * Pricing lookup for traced spans: the team's models whose public name or upstream id is
   * one of `names`, priced or not. Newest edit first, so the caller can break a tie between
   * equally good matches by the most recent edit.
   *
   * Unpriced models are returned on purpose. A team model with a blank price means "no
   * cost" (cross-cutting FAQ Q160, decision 9), the same as on the gateway, so the caller must see
   * it to stop the built-in registry from pricing that model instead (issue #825).
   *
   * @param teamId - The team's UUID.
   * @param names - Model strings as spans report them; an empty list returns nothing.
   * @returns The rows with their connection's provider, which picks the default cache rate.
   */
  async listByNames(
    teamId: string,
    names: string[],
  ): Promise<GatewayModelWithProvider[]> {
    if (names.length === 0) return [];
    return prisma.gatewayModel.findMany({
      where: {
        teamId,
        OR: [{ publicName: { in: names } }, { upstreamModel: { in: names } }],
      },
      // The provider decides the default cache rate, as it does on the gateway.
      include: { credential: { select: { provider: true } } },
      orderBy: { updatedAt: 'desc' },
    });
  }

  /**
   * Applies a partial update, optionally replacing the whole fallback set, and
   * bumps `updatedAt`. Ownership must already be verified by the caller.
   *
   * @param id - Model UUID.
   * @param patch - Any subset of publicName/upstreamModel/credentialId/prices/kind.
   * @param fallbackModelIds - When provided, replaces the ordered fallback set.
   * @returns The updated row with relations, or `null` when `patch.publicName` is taken by
   *   another model of the team (nothing is written).
   */
  async update(
    id: string,
    patch: {
      publicName?: string;
      upstreamModel?: string;
      credentialId?: string;
      inputPricePerM?: Prisma.Decimal | null;
      outputPricePerM?: Prisma.Decimal | null;
      cachedInputPricePerM?: Prisma.Decimal | null;
      searchPricePerK?: Prisma.Decimal | null;
      kind?: GatewayModelKind;
    },
    fallbackModelIds?: string[],
  ): Promise<GatewayModelWithRelations | null> {
    try {
      return await this.applyUpdate(id, patch, fallbackModelIds);
    } catch (err) {
      if (isPublicNameClash(err)) return null;
      throw err;
    }
  }

  /** The transaction behind {@link update}; a name clash propagates as Prisma's P2002. */
  private applyUpdate(
    id: string,
    patch: Parameters<ModelsRepository['update']>[1],
    fallbackModelIds?: string[],
  ): Promise<GatewayModelWithRelations> {
    return prisma.$transaction(async (tx) => {
      const data: Prisma.GatewayModelUpdateInput = { updatedAt: new Date() };
      if (patch.publicName !== undefined) data.publicName = patch.publicName;
      if (patch.upstreamModel !== undefined) data.upstreamModel = patch.upstreamModel;
      if (patch.credentialId !== undefined) {
        data.credential = { connect: { id: patch.credentialId } };
      }
      if (patch.inputPricePerM !== undefined) data.inputPricePerM = patch.inputPricePerM;
      if (patch.outputPricePerM !== undefined) data.outputPricePerM = patch.outputPricePerM;
      if (patch.cachedInputPricePerM !== undefined) data.cachedInputPricePerM = patch.cachedInputPricePerM;
      if (patch.searchPricePerK !== undefined) data.searchPricePerK = patch.searchPricePerK;
      if (patch.kind !== undefined) data.kind = patch.kind;

      await tx.gatewayModel.update({ where: { id }, data });

      if (fallbackModelIds !== undefined) {
        await tx.gatewayModelFallback.deleteMany({ where: { modelId: id } });
        await this.writeFallbacks(tx, id, fallbackModelIds);
      }
      return tx.gatewayModel.findUniqueOrThrow({ where: { id }, include: modelInclude });
    });
  }

  /**
   * Hard-deletes a model; its fallback rows cascade. Ownership pre-verified by caller.
   * @throws {Prisma.PrismaClientKnownRequestError} P2003 if a gateway_request still references it — but
   *   the FK is `SET NULL`, so this does not occur; delete is blocked earlier via {@link isFallbackOfAny}.
   */
  async delete(id: string): Promise<void> {
    await prisma.gatewayModel.delete({ where: { id } });
  }

  /**
   * The name of an active knowledge base that embeds with this model, if any (blocks
   * deletion: its stored vectors only match this model's).
   *
   * @param id - Model UUID.
   * @returns A base name, or null when no active base uses the model.
   */
  async knowledgeBaseUsing(id: string): Promise<string | null> {
    const kb = await prisma.knowledgeBase.findFirst({ where: { embeddingModelId: id, deletedAt: null }, select: { name: true } });
    return kb?.name ?? null;
  }

  /**
   * What this model is used as right now, one example per use, so a kind change can name
   * the thing that would break. Only active knowledge bases and agents count.
   *
   * @param id - Model UUID.
   * @returns The name of a base that embeds with it, of an agent that runs on it, of an agent
   *   that uses it as an attachment's decider, and of one that reranks with it; each null when
   *   there is none.
   */
  async usesOf(
    id: string,
  ): Promise<{ knowledgeBase: string | null; agentModel: string | null; deciderAgent: string | null; rerankAgent: string | null }> {
    const activeAttachment = { agent: { deletedAt: null }, knowledgeBase: { deletedAt: null } };
    const [kb, agent, decider, reranker] = await Promise.all([
      prisma.knowledgeBase.findFirst({ where: { embeddingModelId: id, deletedAt: null }, select: { name: true } }),
      prisma.agent.findFirst({ where: { modelId: id, deletedAt: null }, select: { name: true } }),
      prisma.agentKnowledgeBase.findFirst({
        where: { deciderModelId: id, ...activeAttachment },
        select: { agent: { select: { name: true } } },
      }),
      prisma.agentKnowledgeBase.findFirst({
        where: { rerankModelId: id, ...activeAttachment },
        select: { agent: { select: { name: true } } },
      }),
    ]);
    return {
      knowledgeBase: kb?.name ?? null,
      agentModel: agent?.name ?? null,
      deciderAgent: decider?.agent.name ?? null,
      rerankAgent: reranker?.agent.name ?? null,
    };
  }

  /**
   * Whether this model is used as another model's fallback (blocks deletion).
   *
   * @param id - Model UUID.
   */
  async isFallbackOfAny(id: string): Promise<boolean> {
    const count = await prisma.gatewayModelFallback.count({ where: { fallbackModelId: id } });
    return count > 0;
  }

  /**
   * Looks up candidate fallback models in this team, with what the kind and managed checks need.
   *
   * @param teamId - Isolation boundary.
   * @param ids - Candidate model ids.
   * @returns Each id that is a model in the team, mapped to its public name, kind and managed flag; an id in
   *   another team or not a model at all is absent.
   */
  async fallbackCandidatesInTeam(
    teamId: string,
    ids: string[],
  ): Promise<Map<string, { publicName: string; kind: GatewayModelKind; managed: boolean }>> {
    if (ids.length === 0) return new Map();
    const rows = await prisma.gatewayModel.findMany({
      where: { teamId, id: { in: ids } },
      select: { id: true, publicName: true, kind: true, managed: true },
    });
    return new Map(rows.map((r) => [r.id, { publicName: r.publicName, kind: r.kind, managed: r.managed }]));
  }

  /**
   * A model that falls back to this one and is not of `kind`, so a kind change can name the
   * chain it would split.
   *
   * @param id - Model UUID (the fallback).
   * @param kind - The kind the model would have.
   * @returns The public name of one such model, or null when every model that falls back to
   *   this one is of `kind` (or none does).
   */
  async primaryOfOtherKind(id: string, kind: GatewayModelKind): Promise<string | null> {
    const row = await prisma.gatewayModelFallback.findFirst({
      where: { fallbackModelId: id, model: { kind: { not: kind } } },
      select: { model: { select: { publicName: true } } },
    });
    return row?.model.publicName ?? null;
  }

  // Writes the ordered fallback rows for a model. `position` is the array index.
  private async writeFallbacks(
    tx: Prisma.TransactionClient,
    modelId: string,
    fallbackModelIds: string[],
  ): Promise<void> {
    if (fallbackModelIds.length === 0) return;
    await tx.gatewayModelFallback.createMany({
      data: fallbackModelIds.map((fallbackModelId, position) => ({ modelId, fallbackModelId, position })),
    });
  }
}
