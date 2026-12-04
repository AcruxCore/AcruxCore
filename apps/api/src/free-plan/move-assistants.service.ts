import { ConnectionsRepository } from '../gateway/connections/connections.repository';
import { ConnectionsService } from '../gateway/connections/connections.service';
import { ModelsRepository, ModelsService } from '../gateway/models';
import { AppError, ConflictError, ManagedReadOnlyError, NotFoundError } from '../shared/errors';
import type { FreePlanRepository } from './free-plan.repository';
import type { MoveAssistantsDto, MoveAssistantsResult } from './free-plan.types';

/** Shown when the key has not passed its test call: only a working key may take the agents. */
export const CONNECTION_NOT_VERIFIED_MESSAGE = 'Test this key first. Only a key that works can take over your assistants.';

/** Shown when the provider's model list does not have the model asked for. */
export const MODEL_NOT_FOUND_MESSAGE = 'That model is not on this key. Pick one from the list.';

/** Shown when no agent runs on the provided chat model, so there is nothing to move. */
export const NOTHING_TO_MOVE_MESSAGE = 'No assistant uses the free model.';

/**
 * The unlock screen's "Move my assistants to my own model": one chat model on the team's own
 * key, and every agent that runs on the provided chat model switched to it.
 */
export class MoveAssistantsService {
  constructor(
    private readonly repo: FreePlanRepository,
    private readonly connections: ConnectionsRepository = new ConnectionsRepository(),
    private readonly connectionsService: ConnectionsService = new ConnectionsService(new ConnectionsRepository()),
    private readonly models: ModelsService = new ModelsService(new ModelsRepository()),
  ) {}

  /**
   * Creates a chat model named after `upstreamModel` on the team's own connection, then sets it
   * on every active agent whose run model is the provided chat model, whether the agent names it
   * itself or gets it from its prompt version. The prompts are not changed. The new model's
   * prices come from the provider's own model list when it states them, and are left empty
   * otherwise.
   *
   * The model must be real before any agent moves, or every assistant would break at once. When
   * the provider's list was read and names models, the model must be on it. When there is no list
   * (a provider without one, a list that failed, or an empty one), one test call runs through the
   * new model first. If that call fails, or anything else fails once the model exists, the model
   * is deleted again and nothing moves.
   *
   * @param teamId - The team.
   * @param actorId - The signed-in owner or admin, recorded on the model and in the audit log.
   * @param dto - The connection and the provider's model id.
   * @returns The new model and the agents moved to it.
   * @throws {NotFoundError} When the connection is not in the team.
   * @throws {ManagedReadOnlyError} 403 `MANAGED_READ_ONLY` for the free models' own connection.
   * @throws {ConflictError} 409 `CONNECTION_NOT_VERIFIED` when the key has not passed a test call.
   * @throws {ConflictError} 409 `NOTHING_TO_MOVE` when no agent runs on the provided chat model;
   *   checked before the model is made, so a second click creates no second model.
   * @throws {AppError} 400 `MODEL_NOT_FOUND` when the provider's list was read, names models, and
   *   lacks this one.
   * @throws {AppError} 400 `MODEL_TEST_FAILED` with the provider's error when, with no list, the
   *   test call through the new model fails; the model is deleted again.
   * @throws {CredentialUnusableError} 409 when the key no longer decrypts; the model is deleted again.
   */
  async move(teamId: string, actorId: string, dto: MoveAssistantsDto): Promise<MoveAssistantsResult> {
    const conn = await this.connections.findByIdForTeam(dto.connectionId, teamId);
    if (!conn) throw new NotFoundError('Provider connection not found.');
    if (conn.managed) throw new ManagedReadOnlyError();
    if (!conn.verifiedAt) throw new ConflictError('CONNECTION_NOT_VERIFIED', CONNECTION_NOT_VERIFIED_MESSAGE);

    const agentIds = await this.repo.findAgentIdsOnFreeModel(teamId);
    if (agentIds.length === 0) throw new ConflictError('NOTHING_TO_MOVE', NOTHING_TO_MOVE_MESSAGE);

    const taken = await this.repo.findModelNamesStartingWith(teamId, dto.upstreamModel);
    let publicName = dto.upstreamModel;
    for (let n = 2; taken.has(publicName); n++) publicName = `${dto.upstreamModel}-${n}`;

    const listed = await this.connectionsService.listModels(conn.id, teamId);
    // An empty list proves nothing about the model (some hosts list none), so the test call decides.
    const hasList = listed.ok && (listed.models?.length ?? 0) > 0;
    const fromList = hasList ? listed.models?.find((m) => m.id === dto.upstreamModel) : undefined;
    if (hasList && !fromList) throw new AppError(MODEL_NOT_FOUND_MESSAGE, 400, 'MODEL_NOT_FOUND');
    const pricing = fromList?.pricing;

    const model = await this.models.create(teamId, actorId, {
      publicName,
      upstreamModel: dto.upstreamModel,
      credentialId: conn.id,
      kind: 'chat',
      inputPricePerM: pricing?.inputPricePerM ?? null,
      outputPricePerM: pricing?.outputPricePerM ?? null,
      fallbackModelIds: [],
    });
    // From here a failure of any kind (the test call, a key that no longer decrypts, the agent
    // update) deletes the model again, so a refused move leaves nothing behind.
    try {
      if (!fromList) {
        const test = await this.models.test(model.id, teamId);
        if (!test.ok) {
          throw new AppError(`That model did not answer a test call: ${test.error ?? 'no reason given'}`, 400, 'MODEL_TEST_FAILED');
        }
      }
      await this.repo.setAgentsModel(teamId, agentIds, model.id);
    } catch (err) {
      try {
        await this.models.delete(model.id, teamId, actorId);
      } catch (undoErr) {
        // The caller needs the failure that stopped the move; a failed undo is logged so the
        // left-over model can be found.
        console.error(`[move-assistants] could not delete model ${model.id} after a failed move`, undoErr);
      }
      throw err;
    }
    return { model: { id: model.id, publicName: model.publicName, upstreamModel: model.upstreamModel }, movedAgentIds: agentIds };
  }
}
