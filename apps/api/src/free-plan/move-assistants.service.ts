import { ConnectionsRepository } from '../gateway/connections/connections.repository';
import { ConnectionsService } from '../gateway/connections/connections.service';
import { ModelsRepository, ModelsService } from '../gateway/models';
import { AppError, ConflictError, ManagedReadOnlyError, NotFoundError } from '../shared/errors';
import type { FreePlanRepository } from './free-plan.repository';
import { isOnFreeModelsHost } from './on-free-models-host';
import { enqueueManyOrFail } from '../knowledge/ingest/enqueue-or-fail';
import { KnowledgeRepository } from '../knowledge/knowledge.repository';
import { chatOnce } from './chat-once';
import { embedOnce } from './embed-once';
import type {
  MoveAssistantsDto,
  MoveAssistantsResult,
  TestChatModelDto,
  TestChatModelResult,
  TestEmbeddingModelDto,
  TestEmbeddingModelResult,
} from './free-plan.types';

/** Shown when the key has not passed its test call: only a working key may take the agents. */
export const CONNECTION_NOT_VERIFIED_MESSAGE = 'Test this key first. Only a key that works can take over your assistants.';

/** Shown when the provider's model list does not have the model asked for. */
export const MODEL_NOT_FOUND_MESSAGE = 'That model is not on this key. Pick one from the list.';

/** Shown when nothing this key can take runs on the provided models, so there is nothing to move. */
export const NOTHING_TO_MOVE_MESSAGE = 'Nothing uses the free models that this key can take over.';

/**
 * The Credentials page's "Move everything to my key": one chat model on the team's own key for
 * every agent on the provided chat model and, for every base on the provided embedding model,
 * an embedding model on the key. When the key reaches the free models' own host (OpenRouter)
 * that is the free model's twin, which makes the same vectors, so no base is indexed again. On
 * any other key it is the embedding model the user typed, and the bases are indexed again on it
 * from their stored text (FAQ Q27).
 */
export class MoveAssistantsService {
  constructor(
    private readonly repo: FreePlanRepository,
    private readonly connections: ConnectionsRepository = new ConnectionsRepository(),
    private readonly connectionsService: ConnectionsService = new ConnectionsService(new ConnectionsRepository()),
    private readonly models: ModelsService = new ModelsService(new ModelsRepository()),
    private readonly knowledge: KnowledgeRepository = new KnowledgeRepository(),
  ) {}

  /**
   * One embeddings call through the team's own key with a model id the user typed, so the move
   * card can show whether it works before anything moves. Makes no model.
   *
   * @param teamId - The team.
   * @param dto - The connection and the provider's embedding model id.
   * @returns The vector size, or the provider's error.
   * @throws {NotFoundError} When the connection is not in the team.
   * @throws {ManagedReadOnlyError} 403 `MANAGED_READ_ONLY` for the free models' own connection.
   */
  async testEmbedding(teamId: string, dto: TestEmbeddingModelDto): Promise<TestEmbeddingModelResult> {
    const conn = await this.connections.findByIdForTeam(dto.connectionId, teamId);
    if (!conn) throw new NotFoundError('Provider connection not found.');
    if (conn.managed) throw new ManagedReadOnlyError();
    return embedOnce(conn, dto.upstreamModel);
  }

  /**
   * One chat message through the team's own key with the chat model the user picked or typed, so
   * the move card can show whether it answers before anything moves. Makes no model.
   *
   * @param teamId - The team.
   * @param dto - The connection and the provider's chat model id.
   * @returns How long the answer took, or the provider's error.
   * @throws {NotFoundError} When the connection is not in the team.
   * @throws {ManagedReadOnlyError} 403 `MANAGED_READ_ONLY` for the free models' own connection.
   */
  async testChat(teamId: string, dto: TestChatModelDto): Promise<TestChatModelResult> {
    const conn = await this.connections.findByIdForTeam(dto.connectionId, teamId);
    if (!conn) throw new NotFoundError('Provider connection not found.');
    if (conn.managed) throw new ManagedReadOnlyError();
    return chatOnce(conn, dto.upstreamModel);
  }

  /**
   * Creates a chat model named after `upstreamModel` on the team's own connection and sets it on
   * every active agent whose run model is the provided chat model, whether the agent names it
   * itself or gets it from its prompt version. The prompts are not changed. The new model's
   * prices come from the provider's own model list when it states them, and are left empty
   * otherwise. With no agent on the provided chat model, no chat model is made.
   *
   * On a connection to the free models' own host, it also creates an embedding model with the
   * provided embedding model's id and prices on the connection and sets it on every active base
   * that embeds on the provided model. Same model, same vectors: chunks and dimensions stay.
   * On any other connection, with `dto.embeddingModel`, the embedding model is that id (no
   * prices), and the bases are re-indexed: they take its vector size, lose their chunks, and every
   * document is queued for the ingest job, which embeds its stored text again. A document that
   * cannot be queued is marked failed, to be reprocessed from the base. Without
   * `dto.embeddingModel` the bases stay on the free model.
   *
   * Every model must be real before anything moves, or every assistant would break at once. When
   * the provider's list was read and names models, the chat model must be on it. When there is
   * no list (a provider without one, a list that failed, or an empty one), one test call runs
   * through the new chat model first. The embedding model always gets one test call (on another
   * host, before any model is made, which also gives the vector size). If a call
   * fails, or anything else fails once a model exists, every model this call made is deleted
   * again and nothing moves; agents and bases move together in one transaction.
   *
   * @param teamId - The team.
   * @param actorId - The signed-in owner or admin, recorded on the models and in the audit log.
   * @param dto - The connection and the provider's chat model id.
   * @returns The models made (null for a kind with nothing to move) and what moved to them.
   * @throws {NotFoundError} When the connection is not in the team.
   * @throws {ManagedReadOnlyError} 403 `MANAGED_READ_ONLY` for the free models' own connection.
   * @throws {ConflictError} 409 `CONNECTION_NOT_VERIFIED` when the key has not passed a test call.
   * @throws {ConflictError} 409 `NOTHING_TO_MOVE` when no agent is on the provided chat model and
   *   no base this key can take is on the provided embedding model; checked before any model is
   *   made, so a second click creates nothing.
   * @throws {AppError} 400 `MODEL_NOT_FOUND` when the provider's list was read, names models, and
   *   lacks the chat model.
   * @throws {AppError} 400 `MODEL_TEST_FAILED` with the provider's error when a test call through a
   *   new model fails; the models are deleted again.
   * @throws {CredentialUnusableError} 409 when the key no longer decrypts; the models are deleted again.
   */
  async move(teamId: string, actorId: string, dto: MoveAssistantsDto): Promise<MoveAssistantsResult> {
    const conn = await this.connections.findByIdForTeam(dto.connectionId, teamId);
    if (!conn) throw new NotFoundError('Provider connection not found.');
    if (conn.managed) throw new ManagedReadOnlyError();
    if (!conn.verifiedAt) throw new ConflictError('CONNECTION_NOT_VERIFIED', CONNECTION_NOT_VERIFIED_MESSAGE);

    const agentIds = await this.repo.findAgentIdsOnFreeModel(teamId);
    const sameHost = isOnFreeModelsHost(conn);
    const freeEmbedding = sameHost ? await this.repo.findManagedEmbeddingModel(teamId) : null;
    const typedEmbedding = sameHost ? undefined : dto.embeddingModel;
    const baseIds = freeEmbedding || typedEmbedding ? await this.repo.findBaseIdsOnFreeModel(teamId) : [];
    if (agentIds.length === 0 && baseIds.length === 0) throw new ConflictError('NOTHING_TO_MOVE', NOTHING_TO_MOVE_MESSAGE);

    // A typed embedding model is tested before anything is made; the test also gives its vector size.
    let typedDimensions: number | null = null;
    if (typedEmbedding && baseIds.length > 0) {
      const probe = await embedOnce(conn, typedEmbedding);
      if (!probe.ok) {
        throw new AppError(`The embedding model ${typedEmbedding} did not answer a test call: ${probe.error}`, 400, 'MODEL_TEST_FAILED');
      }
      typedDimensions = probe.dimensions;
    }

    // The chat model is checked against the provider's list before anything is made.
    let chatPricing: { inputPricePerM: number | null; outputPricePerM: number | null } | null = null;
    let chatListed = false;
    if (agentIds.length > 0) {
      const listed = await this.connectionsService.listModels(conn.id, teamId);
      // An empty list proves nothing about the model (some hosts list none), so the test call decides.
      const hasList = listed.ok && (listed.models?.length ?? 0) > 0;
      const fromList = hasList ? listed.models?.find((m) => m.id === dto.upstreamModel) : undefined;
      if (hasList && !fromList) throw new AppError(MODEL_NOT_FOUND_MESSAGE, 400, 'MODEL_NOT_FOUND');
      chatListed = fromList !== undefined;
      chatPricing = { inputPricePerM: fromList?.pricing?.inputPricePerM ?? null, outputPricePerM: fromList?.pricing?.outputPricePerM ?? null };
    }

    const made: string[] = [];
    let result: MoveAssistantsResult;
    let queued: string[];
    try {
      let chat: MoveAssistantsResult['model'] = null;
      if (chatPricing) {
        const m = await this.models.create(teamId, actorId, {
          publicName: await this.freeName(teamId, dto.upstreamModel),
          upstreamModel: dto.upstreamModel,
          credentialId: conn.id,
          kind: 'chat',
          ...chatPricing,
          fallbackModelIds: [],
        });
        made.push(m.id);
        chat = { id: m.id, publicName: m.publicName, upstreamModel: m.upstreamModel };
        if (!chatListed) await this.assertAnswers(m.id, teamId, 'That model');
      }
      let embedding: MoveAssistantsResult['embeddingModel'] = null;
      if (freeEmbedding && baseIds.length > 0) {
        const m = await this.models.create(teamId, actorId, {
          publicName: await this.freeName(teamId, freeEmbedding.upstreamModel),
          upstreamModel: freeEmbedding.upstreamModel,
          credentialId: conn.id,
          kind: 'embedding',
          inputPricePerM: freeEmbedding.inputPricePerM,
          outputPricePerM: freeEmbedding.outputPricePerM,
          fallbackModelIds: [],
        });
        made.push(m.id);
        embedding = { id: m.id, publicName: m.publicName, upstreamModel: m.upstreamModel };
        await this.assertAnswers(m.id, teamId, `The embedding model ${m.upstreamModel}`);
      } else if (typedEmbedding && typedDimensions !== null) {
        const m = await this.models.create(teamId, actorId, {
          publicName: await this.freeName(teamId, typedEmbedding),
          upstreamModel: typedEmbedding,
          credentialId: conn.id,
          kind: 'embedding',
          inputPricePerM: null,
          outputPricePerM: null,
          fallbackModelIds: [],
        });
        made.push(m.id);
        embedding = { id: m.id, publicName: m.publicName, upstreamModel: m.upstreamModel };
      }
      const reindexing = embedding !== null && typedDimensions !== null;
      queued = await this.repo.moveToOwnModels(
        teamId,
        chat ? { ids: agentIds, chatModelId: chat.id } : null,
        embedding ? { ids: baseIds, embeddingModelId: embedding.id, ...(reindexing ? { dimensions: typedDimensions! } : {}) } : null,
      );
      result = {
        model: chat,
        movedAgentIds: chat ? agentIds : [],
        embeddingModel: embedding,
        movedKnowledgeBaseIds: embedding ? baseIds : [],
        reindexing,
      };
    } catch (err) {
      // A refused move leaves nothing behind.
      for (const id of made) {
        try {
          await this.models.delete(id, teamId, actorId);
        } catch (undoErr) {
          // The caller needs the failure that stopped the move; a failed undo is logged so the
          // left-over model can be found.
          console.error(`[move-assistants] could not delete model ${id} after a failed move`, undoErr);
        }
      }
      throw err;
    }
    // After the commit, and outside the undo above: the move has happened, and a job must never
    // read a base before its new model is stored. A document the queue refuses is marked failed.
    if (queued.length > 0) await enqueueManyOrFail(this.knowledge, teamId, queued);
    return result;
  }

  /** `name`, or `name-2`, `name-3`… when the team already has a model by that name. */
  private async freeName(teamId: string, name: string): Promise<string> {
    const taken = await this.repo.findModelNamesStartingWith(teamId, name);
    let publicName = name;
    for (let n = 2; taken.has(publicName); n++) publicName = `${name}-${n}`;
    return publicName;
  }

  /**
   * One test call through a new model; a failure becomes 400 `MODEL_TEST_FAILED`.
   *
   * @param subject - How the message names the model, so a failed embedding test is not read as
   *   a chat-model problem: `That model` or `The embedding model <id>`.
   */
  private async assertAnswers(modelId: string, teamId: string, subject: string): Promise<void> {
    const test = await this.models.test(modelId, teamId);
    if (!test.ok) {
      throw new AppError(`${subject} did not answer a test call: ${test.error ?? 'no reason given'}`, 400, 'MODEL_TEST_FAILED');
    }
  }
}
