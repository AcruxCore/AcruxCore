import prisma from '../shared/db/client';
import { audit } from '../shared/audit';
import { AppError, ConflictError, NotFoundError, ValidationError } from '../shared/errors';
import { DecisionService } from '../gateway/decisions/decision.service';
import { SpansRepository } from '../traces/spans/spans.repository';
import { EmbeddingService } from '../gateway/embeddings/embedding.service';
import { RerankService } from '../gateway/rerank/rerank.service';
import { assertModelKind } from '../gateway/models/model-kind';
import { assertMayIndex, type IndexingCaller } from '../free-plan/indexing-caller';
import { remainingAllowance } from '../free-plan/content-allowance';
import type { GatewayCallContext } from '../gateway/completions/completions.types';
import { KnowledgeRepository } from './knowledge.repository';
import { assertDocumentsBase } from './knowledge-kind';
import { runSearchPipeline, type SearchTraceContext } from './search/search-pipeline';
import { enqueueManyOrFail } from './ingest/enqueue-or-fail';
import {
  toKnowledgeBaseDto,
  type CreateKnowledgeBaseDto,
  type KbSearchResult,
  type KnowledgeBaseDto,
  type KnowledgeBaseWithStats,
  type QuerySettings,
  type UpdateKnowledgeBaseDto,
} from './knowledge.types';

/**
 * Knowledge-base management: create (with an embedding probe), list, read, update and
 * delete. Search and documents live beside it in their own services.
 */
export class KnowledgeService {
  constructor(
    private readonly repo = new KnowledgeRepository(),
    private readonly embeddings = new EmbeddingService(),
    private readonly decisions = new DecisionService(),
    private readonly spans = new SpansRepository(),
    private readonly reranker = new RerankService(),
  ) {}

  /**
   * Creates a base. A documents base first embeds the string `"probe"` with the chosen model,
   * which both proves the model can embed and records the vector size every chunk will have.
   * A tables base has no model, so there is no probe and `dimensions` stays null.
   *
   * @param teamId - Isolation boundary.
   * @param userId - Acting user, or null for an API-key caller.
   * @param dto - Validated body.
   * @param caller - Who asked: only an allowed caller may create a base on a managed (free) model.
   * @returns The new base.
   * @throws {ConflictError} 409 `KB_NAME_TAKEN` when an active base has this name.
   * @throws {NotFoundError} The embedding model is not one of this team's.
   * @throws {ForbiddenError} 403 `FREE_MODEL_NOT_ALLOWED` for a managed model and a caller that may
   *   not index on it (an API key); nothing is created and nothing is embedded.
   * @throws {AppError} 400 `MODEL_KIND_MISMATCH` when the model's kind is not `embedding` (checked
   *   before the probe), or 400 `EMBEDDING_PROBE_FAILED` when the model cannot embed (documents base).
   */
  async create(teamId: string, userId: string | null, dto: CreateKnowledgeBaseDto, caller: IndexingCaller): Promise<KnowledgeBaseDto> {
    await this.assertNameFree(teamId, dto.name);
    if (dto.kind !== 'tables') assertMayIndex(caller, await this.assertEmbeddingModel(teamId, dto.embeddingModelId));
    // Checked again by the insert: the name check above only spares the probe on a clash it can see.
    const row =
      dto.kind === 'tables'
        ? await this.repo.create({ teamId, name: dto.name, description: dto.description, kind: 'tables', createdBy: userId })
        : await this.repo.create({
            ...dto,
            // "By meaning" never overlaps chunks, so its stored overlap is always 0.
            chunkOverlap: dto.chunkStrategy === 'semantic' ? 0 : dto.chunkOverlap,
            teamId,
            dimensions: await this.probe(teamId, dto.embeddingModelId, caller),
            createdBy: userId,
          });
    if (!row) throw nameTaken(dto.name);
    if (userId) {
      void audit(prisma, { teamId, actorId: userId, event: 'knowledge_base_created', metadata: { knowledgeBaseId: row.id, name: row.name } });
    }
    return toKnowledgeBaseDto(row);
  }

  /**
   * @param teamId - Isolation boundary.
   * @returns `{ data }` with every active base, newest first.
   */
  async list(teamId: string): Promise<{ data: KnowledgeBaseDto[] }> {
    return { data: (await this.repo.list(teamId)).map(toKnowledgeBaseDto) };
  }

  /**
   * @param teamId - Isolation boundary.
   * @param id - Base id.
   * @returns The base.
   * @throws {NotFoundError} Absent, deleted or another team's.
   */
  async get(teamId: string, id: string): Promise<KnowledgeBaseDto> {
    return toKnowledgeBaseDto(await this.load(teamId, id));
  }

  /**
   * Updates name, description, chunk settings or the embedding model. A new model is
   * probed like on create, and refused once the base holds documents: their vectors were
   * made by the old model and would no longer be comparable with a query.
   *
   * A `semantic` base always stores `chunkOverlap` 0, and its overlap never triggers a
   * re-ingest. Really changing `chunkStrategy`, `chunkSize` or (for other methods)
   * `chunkOverlap` re-ingests: every `ready`
   * or `failed` document goes `pending` and is queued, and its old chunks stay searchable
   * until the new ones replace them. Documents already `pending` or `processing` are not
   * touched here. A `processing` one re-reads the base's settings just before it stores its chunks and
   * re-chunks if they changed; a `pending` one reads them when it starts.
   *
   * @param teamId - Isolation boundary.
   * @param userId - Acting user, or null.
   * @param id - Base id.
   * @param dto - Validated body.
   * @param caller - Who asked: a new model, or chunk settings that re-ingest, on a managed (free)
   *   model need an allowed caller. A rename or description change never does, nor does resending
   *   the current model id.
   * @returns The updated base and `reingesting`, how many documents were queued again. A document the
   *   queue refused is stored as `failed` (reprocess it), and the settings stay saved. On the free
   *   plan, a document that failed with no chunks is queued only while allowance remains for it.
   * @throws {NotFoundError} The base or the new model is not this team's.
   * @throws {ConflictError} 409 `KB_NAME_TAKEN`.
   * @throws {ValidationError} The merged chunk settings have overlap ≥ size.
   * @throws {AppError} 400 `KB_MODEL_LOCKED`, 400 `MODEL_KIND_MISMATCH` (the model is not an embedding
   *   model), 400 `EMBEDDING_PROBE_FAILED`, or 400 `KB_KIND_MISMATCH` for a model or chunk setting on a
   *   tables base.
   * @throws {ForbiddenError} 403 `FREE_MODEL_NOT_ALLOWED` when the change would embed on a managed
   *   model and the caller may not (an API key); nothing is changed.
   */
  async update(
    teamId: string,
    userId: string | null,
    id: string,
    dto: UpdateKnowledgeBaseDto,
    caller: IndexingCaller,
  ): Promise<KnowledgeBaseDto & { reingesting: number }> {
    const current = await this.load(teamId, id);
    if (
      current.kind === 'tables' &&
      (dto.embeddingModelId !== undefined || dto.chunkStrategy !== undefined || dto.chunkSize !== undefined || dto.chunkOverlap !== undefined)
    ) {
      // Also keeps the re-ingest below from ever queueing a tables-base document.
      assertDocumentsBase(current, 'The embedding model and chunk settings');
    }
    if (dto.name !== undefined && dto.name !== current.name) await this.assertNameFree(teamId, dto.name);
    const chunkStrategy = dto.chunkStrategy ?? current.chunkStrategy;
    const chunkSize = dto.chunkSize ?? current.chunkSize;
    // "By meaning" has no overlap: store 0, whatever was sent or stored before.
    const chunkOverlap = chunkStrategy === 'semantic' ? 0 : (dto.chunkOverlap ?? current.chunkOverlap);
    if (chunkOverlap >= chunkSize) throw new ValidationError('chunkOverlap must be smaller than chunkSize.');
    // Overlap is ignored by "By meaning", so on a base that stays semantic it never re-embeds.
    const rechunk =
      chunkStrategy !== current.chunkStrategy ||
      chunkSize !== current.chunkSize ||
      (chunkStrategy !== 'semantic' && chunkOverlap !== current.chunkOverlap);
    if (rechunk) assertMayIndex(caller, current.embeddingModel);

    let dimensions: number | undefined;
    if (dto.embeddingModelId !== undefined) {
      const model = await this.assertEmbeddingModel(teamId, dto.embeddingModelId);
      // Resending the current model (a full-body rename) changes no embedding: it is never
      // refused by the free plan, and an empty base re-probes it only when it is the team's own
      // (a managed model's upstream, and so its size, never changes under a base).
      const sameModel = dto.embeddingModelId === current.embeddingModelId;
      if (!sameModel) assertMayIndex(caller, model);
      if (current.documentCount > 0) {
        if (!sameModel) {
          throw new AppError(
            'This knowledge base already has documents embedded with its current model. Delete its documents first, or create a new knowledge base.',
            400,
            'KB_MODEL_LOCKED',
          );
        }
      } else if (!(sameModel && model.managed)) {
        dimensions = await this.probe(teamId, dto.embeddingModelId, caller);
      }
    }

    const overlapPatch = current.kind === 'documents' ? { chunkOverlap } : {};
    if (!(await this.repo.update(id, { ...dto, ...overlapPatch, ...(dimensions !== undefined ? { dimensions } : {}) }))) {
      throw nameTaken(dto.name!);
    }
    if (userId) {
      void audit(prisma, { teamId, actorId: userId, event: 'knowledge_base_updated', metadata: { knowledgeBaseId: id, fields: Object.keys(dto) } });
    }
    // A document that failed with no chunks is read again only while the free plan has room for it.
    const queued = rechunk
      ? await this.repo.markSettledDocumentsPending(id, {
          websitePages: await remainingAllowance(teamId, 'websitePages', id),
          documents: await remainingAllowance(teamId, 'documents', id),
        })
      : [];
    // A document that could not be queued is `failed` (reprocessable), so it is not counted as re-ingesting.
    const failed = await enqueueManyOrFail(this.repo, teamId, queued);
    return { ...(await this.get(teamId, id)), reingesting: queued.length - failed.size };
  }

  /**
   * Deletes the base, its documents and their chunks, and detaches it from agents.
   *
   * @param teamId - Isolation boundary.
   * @param userId - Acting user, or null.
   * @param id - Base id.
   * @throws {NotFoundError} Absent, deleted or another team's.
   */
  async remove(teamId: string, userId: string | null, id: string): Promise<void> {
    const current = await this.load(teamId, id);
    await this.repo.softDelete(id);
    if (userId) {
      void audit(prisma, { teamId, actorId: userId, event: 'knowledge_base_deleted', metadata: { knowledgeBaseId: id, name: current.name } });
    }
  }

  /**
   * Embeds the query with the base's own model, then runs the optional rerank and decide
   * stages in `settings` (see {@link runSearchPipeline}). The dashboard's test box and the
   * agent runner both call this. A failing rerank or decide stage never fails the search.
   *
   * @param ctx - The caller's gateway scope (virtual key limits apply to the embedding and decision calls).
   * @param id - Base id.
   * @param query - Search text.
   * @param settings - `topK` and the optional rerank and decider settings.
   * @param trace - When given, the `embedding`, `rerank` and `decision` spans go under this parent;
   *   `capturePayloads` also stores the rerank and decision spans' input and output.
   * @param opts - `userMessage`: the user's latest message, shown to the decider.
   * @returns Kept hits (best first), dropped hits and each stage's outcome; no hits when no document is `ready` yet.
   * @throws {NotFoundError} The base, the rerank model or the decider model is not this team's.
   * @throws {AppError} 400 `MODEL_KIND_MISMATCH` when the rerank model's kind is not `rerank` or the
   *   decider model's is not `decision`.
   * @throws {AppError} 400 `KB_KIND_MISMATCH` for a tables base.
   * @throws Any {@link EmbeddingService.embed} error.
   */
  async search(
    ctx: GatewayCallContext,
    id: string,
    query: string,
    settings: QuerySettings,
    trace?: SearchTraceContext,
    opts: { userMessage?: string } = {},
  ): Promise<KbSearchResult> {
    const kb = assertDocumentsBase(await this.load(ctx.teamId, id), 'Search');
    if (settings.rerankModelId) {
      const reranker = await this.repo.findGatewayModel(ctx.teamId, settings.rerankModelId);
      if (!reranker) throw new NotFoundError('Rerank model not found.');
      assertModelKind(reranker, 'rerank', 'a rerank model');
    }
    if (settings.deciderModelId) {
      const decider = await this.repo.findGatewayModel(ctx.teamId, settings.deciderModelId);
      if (!decider) throw new NotFoundError('Decision model not found.');
      assertModelKind(decider, 'decision', 'a decision model');
    }
    return runSearchPipeline(
      { repo: this.repo, embeddings: this.embeddings, decisions: this.decisions, spans: this.spans, rerank: this.reranker },
      kb,
      ctx,
      query,
      settings,
      trace,
      opts,
    );
  }

  /**
   * @throws {NotFoundError} Absent, deleted or another team's.
   */
  async load(teamId: string, id: string): Promise<KnowledgeBaseWithStats> {
    const row = await this.repo.findById(teamId, id);
    if (!row) throw new NotFoundError('Knowledge base not found.');
    return row;
  }

  private async assertNameFree(teamId: string, name: string): Promise<void> {
    if (await this.repo.findActiveByName(teamId, name)) throw nameTaken(name);
  }

  /**
   * Refuses a model that is not this team's (404) or not an embedding model (400
   * `MODEL_KIND_MISMATCH`), before the probe spends a provider call on it.
   *
   * @returns The model, for the free-plan check.
   */
  private async assertEmbeddingModel(teamId: string, modelId: string): Promise<{ managed: boolean }> {
    const model = await this.repo.findGatewayModel(teamId, modelId);
    if (!model) throw new NotFoundError('Embedding model not found.');
    assertModelKind(model, 'embedding', "a knowledge base's embedding model");
    return model;
  }

  /** Embeds `"probe"`; any failure but "no such model" becomes a 400 naming the reason. */
  private async probe(teamId: string, modelId: string, caller: IndexingCaller): Promise<number> {
    try {
      const out = await this.embeddings.embed({ teamId, ...caller }, modelId, ['probe']);
      if (out.dimensions < 1) throw new Error('the provider returned an empty vector');
      return out.dimensions;
    } catch (err) {
      if (err instanceof NotFoundError) throw err;
      const reason = err instanceof Error ? err.message : String(err);
      throw new AppError(`Could not embed with this model: ${reason}`, 400, 'EMBEDDING_PROBE_FAILED');
    }
  }
}

/**
 * @param name - The name asked for.
 * @returns The 409 for a name another active base of the team already has.
 */
function nameTaken(name: string): ConflictError {
  return new ConflictError('KB_NAME_TAKEN', `A knowledge base named "${name}" already exists.`);
}
