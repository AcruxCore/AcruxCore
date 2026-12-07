import { Prisma } from '@prisma/client';
import { ModelsRepository, GatewayModelWithRelations } from './models.repository';
import { ConnectionsRepository } from '../connections/connections.repository';
import { resolveConnectionSecret } from '../connections/connection-secret';
import { connectionHeaders } from '../connections/connection-headers';
import { getAdapter, ProviderError } from '../providers/adapter';
import type { ProviderCredentials } from '../providers/types';
import type { GatewayModelKind } from '@prisma/client';
import { CreateModelDto, UpdateModelDto, GatewayModelDto, ModelTestResult } from './models.types';
import { assertKindFitsProvider, assertModelKind, kindPhrase } from './model-kind';
import { RerankService } from '../rerank/rerank.service';
import { DecisionService } from '../decisions/decision.service';
import type { ProviderKind } from '../connections/connections.types';
import { audit } from '../../shared/audit';
import prisma from '../../shared/db/client';
import { AppError, ConflictError, ManagedReadOnlyError, NotFoundError, ValidationError } from '../../shared/errors';
import { assertModelNameNotReserved } from './reserved-model-names';

// Reads the base_url out of a credential's JSONB config (openai_compatible only).
function credentialBaseUrl(config: unknown): string | undefined {
  const c = (config ?? {}) as Record<string, unknown>;
  return typeof c['base_url'] === 'string' ? (c['base_url'] as string) : undefined;
}

/** Converts a nullable price number to a Prisma Decimal (or null). */
function toDecimal(n: number | null | undefined): Prisma.Decimal | null {
  return n == null ? null : new Prisma.Decimal(n);
}

/**
 * Business logic for the model registry: validates the bound credential and the
 * fallback chain, prefills pricing for known upstream models, emits audit events,
 * and runs the diagnostic Test call.
 */
export class ModelsService {
  constructor(
    private readonly repo: ModelsRepository,
    private readonly connectionsRepo: ConnectionsRepository = new ConnectionsRepository(),
    private readonly reranker: RerankService = new RerankService(),
    private readonly decider: DecisionService = new DecisionService(),
  ) {}

  /**
   * Registers a model. A price omitted from the payload is stored as null, for every
   * upstream model: the static registry is not used to fill it in, because it knows
   * only a handful of models and goes stale (owner decision, cross-cutting FAQ Q160).
   * A null price gives a null cost; the user types the provider's prices.
   *
   * @param teamId - The team the model belongs to.
   * @param actorId - The creating user (createdBy + audit).
   * @param dto - Validated create payload.
   * @returns The created model as a DTO.
   * @throws {ValidationError} If the credential is not in the team, or 400 when `publicName` is
   *   `free-chat` or `free-embedding` (reserved for the free models).
   * @throws {AppError} 400 MODEL_KIND_MISMATCH if the kind does not fit the credential's provider
   *   (a Jina credential serves only `rerank` models, and a `rerank` model needs one).
   * @throws {AppError} 400 INVALID_FALLBACK if any fallback id is unknown/self/duplicate.
   * @throws {AppError} 400 MODEL_KIND_MISMATCH if a fallback's kind is not the model's kind.
   * @throws {ManagedReadOnlyError} 403 MANAGED_READ_ONLY if the credential is the free plan's
   *   managed connection: its key is ours, so a team cannot register models on it.
   * @throws {ConflictError} 409 MODEL_NAME_TAKEN if the team already has a model with this
   *   `publicName` (callers route by that name, so it must be unique in the team).
   */
  async create(teamId: string, actorId: string, dto: CreateModelDto): Promise<GatewayModelDto> {
    assertModelNameNotReserved(dto.publicName);
    const provider = await this.assertCredentialInTeam(dto.credentialId, teamId);
    assertKindFitsProvider(dto.publicName, dto.kind, provider);
    await this.assertValidFallbacks(teamId, dto.fallbackModelIds, null, dto.publicName, dto.kind);

    const row = await this.repo.create({
      teamId,
      publicName: dto.publicName,
      upstreamModel: dto.upstreamModel,
      credentialId: dto.credentialId,
      inputPricePerM: toDecimal(dto.inputPricePerM ?? null),
      outputPricePerM: toDecimal(dto.outputPricePerM ?? null),
      // Null means "the provider's default cache rate".
      cachedInputPricePerM: toDecimal(dto.cachedInputPricePerM ?? null),
      searchPricePerK: toDecimal(dto.searchPricePerK ?? null),
      kind: dto.kind,
      createdBy: actorId,
      fallbackModelIds: this.dedupe(dto.fallbackModelIds),
    });
    if (!row) throw modelNameTaken(dto.publicName);

    await audit(prisma, {
      teamId,
      actorId,
      event: 'gateway_model_created',
      metadata: { modelId: row.id, publicName: row.publicName, upstreamModel: row.upstreamModel },
    });

    return this.toDto(row);
  }

  /**
   * Lists the team's models.
   * @param teamId - The current team's UUID.
   * @param kind - When given, only models of this kind (a picker asks for its own kind).
   */
  async list(teamId: string, kind?: GatewayModelKind): Promise<GatewayModelDto[]> {
    const rows = await this.repo.listByTeam(teamId, kind);
    return rows.map((r) => this.toDto(r));
  }

  /**
   * Gets one model scoped to the team.
   * @throws {NotFoundError} If missing or in another team.
   */
  async get(id: string, teamId: string): Promise<GatewayModelDto> {
    const row = await this.repo.findByIdForTeam(id, teamId);
    if (!row) throw new NotFoundError('Model not found.');
    return this.toDto(row);
  }

  /**
   * Updates a model. Omitted price fields are left unchanged (PATCH semantics);
   * an explicit null clears a price. Passing `fallbackModelIds` replaces the chain.
   *
   * @throws {NotFoundError} If missing or in another team.
   * @throws {ValidationError} If a new credential is not in the team.
   * @throws {AppError} 400 INVALID_FALLBACK on a bad fallback set.
   * @throws {ConflictError} 409 MODEL_NAME_TAKEN when `publicName` changes to a name another
   *   model of the team has.
   * @throws {ConflictError} 409 MODEL_KIND_IN_USE when `kind` changes while the model is used as
   *   its old kind (a base embeds with it, an agent runs on it, or an attachment decides or
   *   reranks with it). Checked before the provider fit below.
   * @throws {AppError} 400 MODEL_KIND_MISMATCH when the new kind or credential leaves a kind
   *   its credential's provider cannot serve, or when a fallback (new, or kept across a kind
   *   change) is not of the model's kind.
   * @throws {ConflictError} 409 MODEL_KIND_IN_USE also when another model falls back to this one
   *   and the new kind is not that model's kind.
   * @throws {ConflictError} 409 MODEL_IN_USE_BY_KNOWLEDGE_BASE when `upstreamModel` changes while an
   *   active knowledge base embeds with the model.
   * @throws {ManagedReadOnlyError} 403 MANAGED_READ_ONLY on a managed model, or when the new
   *   credential is the managed connection.
   * @throws {ValidationError} 400 when a rename asks for `free-chat` or `free-embedding`.
   */
  async update(
    id: string,
    teamId: string,
    actorId: string,
    dto: UpdateModelDto,
  ): Promise<GatewayModelDto> {
    const existing = await this.repo.findByIdForTeam(id, teamId);
    if (!existing) throw new NotFoundError('Model not found.');
    if (existing.managed) throw new ManagedReadOnlyError();
    if (dto.publicName !== undefined && dto.publicName !== existing.publicName) assertModelNameNotReserved(dto.publicName);

    const provider =
      dto.credentialId !== undefined ? await this.assertCredentialInTeam(dto.credentialId, teamId) : existing.credential.provider;
    const kind = dto.kind ?? existing.kind;
    const publicName = dto.publicName ?? existing.publicName;
    if (dto.fallbackModelIds !== undefined) {
      await this.assertValidFallbacks(teamId, dto.fallbackModelIds, id, publicName, kind);
    } else if (kind !== existing.kind) {
      // The chain it keeps must still be of its kind.
      for (const f of existing.fallbacks) assertModelKind(f.fallbackModel, kind, `a fallback for "${publicName}"`);
    }
    if (dto.kind !== undefined && dto.kind !== existing.kind) await this.assertKindFree(id, existing.publicName, dto.kind);
    if (dto.upstreamModel !== undefined && dto.upstreamModel !== existing.upstreamModel) {
      // A base's stored vectors only compare with vectors from the model that made them. A
      // new upstream model (text-embedding-3-small -> -large) makes every search on the base
      // fail on a size mismatch, or, at the same size, return meaningless matches.
      const kbName = await this.repo.knowledgeBaseUsing(id);
      if (kbName) {
        throw new ConflictError(
          'MODEL_IN_USE_BY_KNOWLEDGE_BASE',
          `The knowledge base "${kbName}" embeds its documents with this model, so its upstream model cannot change. Register a new model and create a knowledge base with it instead.`,
        );
      }
    }
    if (dto.kind !== undefined || dto.credentialId !== undefined) {
      assertKindFitsProvider(publicName, kind, provider);
    }

    const patch: {
      publicName?: string;
      upstreamModel?: string;
      credentialId?: string;
      inputPricePerM?: Prisma.Decimal | null;
      outputPricePerM?: Prisma.Decimal | null;
      cachedInputPricePerM?: Prisma.Decimal | null;
      searchPricePerK?: Prisma.Decimal | null;
      kind?: GatewayModelKind;
    } = {};
    if (dto.publicName !== undefined) patch.publicName = dto.publicName;
    if (dto.upstreamModel !== undefined) patch.upstreamModel = dto.upstreamModel;
    if (dto.credentialId !== undefined) patch.credentialId = dto.credentialId;
    if (dto.inputPricePerM !== undefined) patch.inputPricePerM = toDecimal(dto.inputPricePerM);
    if (dto.outputPricePerM !== undefined) patch.outputPricePerM = toDecimal(dto.outputPricePerM);
    if (dto.cachedInputPricePerM !== undefined) patch.cachedInputPricePerM = toDecimal(dto.cachedInputPricePerM);
    if (dto.searchPricePerK !== undefined) patch.searchPricePerK = toDecimal(dto.searchPricePerK);
    if (dto.kind !== undefined) patch.kind = dto.kind;

    const fallbacks =
      dto.fallbackModelIds !== undefined ? this.dedupe(dto.fallbackModelIds) : undefined;

    const row = await this.repo.update(id, patch, fallbacks);
    if (!row) throw modelNameTaken(publicName);

    await audit(prisma, {
      teamId,
      actorId,
      event: 'gateway_model_updated',
      metadata: { modelId: id, publicName: row.publicName },
    });

    return this.toDto(row);
  }

  /**
   * Deletes a model. Blocked (409) while it is another model's fallback or an active
   * knowledge base's embedding model.
   *
   * @throws {NotFoundError} If missing or in another team.
   * @throws {ConflictError} 409 MODEL_IS_FALLBACK if referenced by another model's chain;
   *   409 MODEL_IN_USE_BY_KNOWLEDGE_BASE while an active knowledge base embeds with it.
   * @throws {ManagedReadOnlyError} 403 MANAGED_READ_ONLY on a managed model.
   */
  async delete(id: string, teamId: string, actorId: string): Promise<void> {
    const existing = await this.repo.findByIdForTeam(id, teamId);
    if (!existing) throw new NotFoundError('Model not found.');
    if (existing.managed) throw new ManagedReadOnlyError();

    if (await this.repo.isFallbackOfAny(id)) {
      throw new ConflictError('MODEL_IS_FALLBACK', 'This model is used as a fallback by another model.');
    }
    const kbName = await this.repo.knowledgeBaseUsing(id);
    if (kbName) {
      throw new ConflictError(
        'MODEL_IN_USE_BY_KNOWLEDGE_BASE',
        `The knowledge base "${kbName}" embeds its documents with this model. Delete that knowledge base first.`,
      );
    }

    await this.repo.delete(id);

    await audit(prisma, {
      teamId,
      actorId,
      event: 'gateway_model_deleted',
      metadata: { modelId: id, publicName: existing.publicName },
    });
  }

  /**
   * Fires a minimal completion through the model's credential to verify it works.
   * No `max_tokens` cap is sent: reasoning models (o1/o3/o4-mini/gpt-5) spend
   * tokens on internal thinking before emitting output, so a tiny cap makes them
   * 400 with "max_tokens or model output limit was reached". Each provider
   * applies its own default, and the trivial "ping" prompt keeps the response
   * short on non-reasoning models. Never throws to the client; a provider failure
   * returns `ok:false`. Does not touch budgets or the usage log. Only a `chat` model is sent a
   * completion: an `embedding` model gets one embeddings call, a `decision` model one Decisions
   * call and a `rerank` model a one-document rerank call. A chat call to an embedding model fails
   * (OpenAI answers 403), which made a working model look broken.
   *
   * @param id - Model UUID.
   * @param teamId - Isolation boundary.
   * @returns `{ ok, latencyMs }` on success or `{ ok:false, error }` on failure.
   * @throws {NotFoundError} If the model is missing or in another team.
   * @throws {ManagedReadOnlyError} 403 MANAGED_READ_ONLY on the free plan's managed models.
   */
  async test(id: string, teamId: string): Promise<ModelTestResult> {
    const row = await this.repo.findByIdForTeam(id, teamId);
    if (!row) throw new NotFoundError('Model not found.');
    // A test would call OpenRouter with the platform key outside the gateway's origin rule.
    if (row.managed) throw new ManagedReadOnlyError();
    if (row.kind === 'rerank') return this.testRerank(id, teamId);
    if (row.kind === 'decision') return this.testDecision(id, teamId);

    const adapter = getAdapter(row.credential.provider);
    const creds: ProviderCredentials = {
      apiKey: resolveConnectionSecret(row.credential),
      baseUrl: credentialBaseUrl(row.credential.config),
      headers: connectionHeaders(row.credential.config, row.credential.id),
    };
    const startedAt = Date.now();
    try {
      if (row.kind === 'embedding') {
        if (!adapter.embed) return { ok: false, error: `${row.credential.provider} has no embeddings API.` };
        await adapter.embed({ model: row.upstreamModel, input: ['ping'] }, creds);
      } else {
        await adapter.chatCompletion(
          { model: row.upstreamModel, messages: [{ role: 'user', content: 'ping' }] },
          creds,
        );
      }
      return { ok: true, latencyMs: Date.now() - startedAt };
    } catch (err) {
      const message = err instanceof ProviderError || err instanceof Error ? err.message : 'Unknown error';
      // This screen is where an operator comes to check a connection, so a refused
      // target address has to say what to do about it — the same sentence the
      // completion path adds for PROVIDER_ADDRESS_BLOCKED. Without it the answer
      // is a bare adapter message with nothing actionable in it.
      if (err instanceof ProviderError && err.providerCode === 'SSRF_BLOCKED') {
        return {
          ok: false,
          error: `${message}. Check this connection's base URL — it must be a public address.`,
        };
      }
      return { ok: false, error: message };
    }
  }

  // ── Helpers ───────────────────────────────────────────────────────────────

  // The Test call for a rerank model: one document through the rerank probe.
  private async testRerank(id: string, teamId: string): Promise<ModelTestResult> {
    const startedAt = Date.now();
    try {
      await this.reranker.probe(teamId, id);
      return { ok: true, latencyMs: Date.now() - startedAt };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : 'Unknown error' };
    }
  }

  // The Test call for a decision model: one question through the Decisions probe.
  private async testDecision(id: string, teamId: string): Promise<ModelTestResult> {
    const startedAt = Date.now();
    try {
      await this.decider.probe(teamId, id);
      return { ok: true, latencyMs: Date.now() - startedAt };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : 'Unknown error' };
    }
  }

  private dedupe(ids: string[]): string[] {
    return [...new Set(ids)];
  }

  // Refuses a kind change that would leave a base, an agent or an attachment holding a model
  // of the wrong kind: the save checks would pass it once, and the next run would fail.
  private async assertKindFree(id: string, publicName: string, kind: GatewayModelKind): Promise<void> {
    const uses = await this.repo.usesOf(id);
    const blocking: Array<[GatewayModelKind, string | null, string]> = [
      ['embedding', uses.knowledgeBase, `the knowledge base "${uses.knowledgeBase}" embeds with it`],
      ['chat', uses.agentModel, `the agent "${uses.agentModel}" runs on it`],
      ['decision', uses.deciderAgent, `the agent "${uses.deciderAgent}" uses it as a decision model`],
      ['rerank', uses.rerankAgent, `the agent "${uses.rerankAgent}" reranks with it`],
    ];
    for (const [usedAs, name, why] of blocking) {
      if (name !== null && kind !== usedAs) {
        throw new ConflictError(
          'MODEL_KIND_IN_USE',
          `"${publicName}" cannot become ${kindPhrase(kind)} model: ${why}. Pick another model there first.`,
        );
      }
    }
    // A chain holds one kind: the gateway would send a call meant for the primary to this model.
    const primary = await this.repo.primaryOfOtherKind(id, kind);
    if (primary !== null) {
      throw new ConflictError(
        'MODEL_KIND_IN_USE',
        `"${publicName}" cannot become ${kindPhrase(kind)} model: the model "${primary}" falls back to it. Remove it from that model's fallbacks first.`,
      );
    }
  }

  // Returns the credential's provider, for the kind check. The managed connection is refused:
  // only the free plan's own models live on it.
  private async assertCredentialInTeam(credentialId: string, teamId: string): Promise<ProviderKind> {
    const cred = await this.connectionsRepo.findByIdForTeam(credentialId, teamId);
    if (!cred) throw new ValidationError('credentialId does not reference a credential in this team.');
    if (cred.managed) throw new ManagedReadOnlyError();
    return cred.provider;
  }

  // Validates the fallback set: no self-reference, every id belongs to a model in the team,
  // every fallback is of the model's own kind (a call for a chat model must never reach
  // an embedding or rerank model), and none is a managed model (a failing call on a team's own
  // key must never spill onto ours). `ownId` is the model being edited (excluded).
  private async assertValidFallbacks(
    teamId: string,
    ids: string[],
    ownId: string | null,
    ownName: string,
    kind: GatewayModelKind,
  ): Promise<void> {
    const unique = this.dedupe(ids);
    if (ownId && unique.includes(ownId)) {
      throw new AppError('A model cannot fall back to itself.', 400, 'INVALID_FALLBACK');
    }
    const existing = await this.repo.fallbackCandidatesInTeam(teamId, unique);
    const missing = unique.filter((id) => !existing.has(id));
    if (missing.length > 0) {
      throw new AppError(
        `Unknown fallback model id(s): ${missing.join(', ')}.`,
        400,
        'INVALID_FALLBACK',
      );
    }
    for (const fallback of existing.values()) {
      if (fallback.managed) {
        throw new AppError(
          `"${fallback.publicName}" is a free model we provide and cannot be a fallback.`,
          400,
          'INVALID_FALLBACK',
        );
      }
      assertModelKind(fallback, kind, `a fallback for "${ownName}"`);
    }
  }

  // Maps a DB row (with relations) to the read DTO.
  private toDto(row: GatewayModelWithRelations): GatewayModelDto {
    return {
      id: row.id,
      publicName: row.publicName,
      upstreamModel: row.upstreamModel,
      credentialId: row.credentialId,
      credentialLabel: row.credential.label,
      provider: row.credential.provider,
      inputPricePerM: row.inputPricePerM ? row.inputPricePerM.toNumber() : null,
      outputPricePerM: row.outputPricePerM ? row.outputPricePerM.toNumber() : null,
      cachedInputPricePerM: row.cachedInputPricePerM ? row.cachedInputPricePerM.toNumber() : null,
      searchPricePerK: row.searchPricePerK ? row.searchPricePerK.toNumber() : null,
      kind: row.kind,
      managed: row.managed,
      fallbacks: row.fallbacks.map((f) => ({
        id: f.fallbackModel.id,
        publicName: f.fallbackModel.publicName,
      })),
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }
}

/**
 * The 409 for a public name another model of the team already has.
 *
 * @param publicName - The name that was asked for.
 * @returns A `MODEL_NAME_TAKEN` {@link ConflictError} naming it.
 */
function modelNameTaken(publicName: string): ConflictError {
  return new ConflictError('MODEL_NAME_TAKEN', `A model named "${publicName}" already exists.`);
}
