import { Prisma } from '@prisma/client';
import { ExperimentsRepository, ExperimentWithRuns } from './experiments.repository';
import {
  CreateExperimentDto,
  CreateExperimentResult,
  ExperimentConfig,
  ExperimentDto,
} from './experiments.types';
import { assertWithinGridCeiling } from './grid-ceiling';
import { DatasetsRepository } from '../datasets/datasets.repository';
import { PromptsRepository } from '../../prompts/prompts.repository';
import { VersionsRepository } from '../../prompts/versions/versions.repository';
import { DatasetsService } from '../datasets/datasets.service';
import { ConflictError, NotFoundError } from '../../shared/errors';
import { AliasesRepository } from '../../prompts/aliases/aliases.repository';
import { AliasesService } from '../../prompts/aliases/aliases.service';
import { assertModelRegistered, assertNoFreeModels, resolveJudgePromptVersion } from '../judge';
import { AgentsRepository } from '../../agents/agents.repository';

/**
 * Business logic for the experiments domain: creating an experiment (a
 * dataset + prompt-version×model grid to sweep), and listing/reading them.
 * Run-starting logic (freezing the example snapshot, resolving the grid,
 * enqueuing cell jobs) is added in a later task — this service only persists
 * the experiment definition.
 */
export class ExperimentsService {
  constructor(
    private readonly repo: ExperimentsRepository,
    private readonly datasetsRepo: DatasetsRepository,
  ) {}

  /**
   * Read-only lookups for the two ids a create request supplies from its body.
   * Held inline rather than injected, mirroring `GatewayService`, which resolves
   * a client-supplied prompt version the same way.
   */
  private readonly prompts = new PromptsRepository();
  private readonly promptVersions = new VersionsRepository();
  private readonly aliasesRepo = new AliasesRepository();
  private readonly aliases = new AliasesService();

  /**
   * Creates an experiment after validating that the referenced dataset
   * belongs to the caller's team.
   *
   * @param teamId - Isolation boundary.
   * @param createdBy - The caller's user id (nullable for team-scoped API keys); becomes `createdBy`.
   * @param dto - Validated payload: dataset id, optional prompt id/name, and the version/model sweep.
   * @returns The created experiment, plus a non-blocking `promptMismatchWarning`
   *   when `prompt_id` is given and some of the dataset's examples were sourced
   *   from a different prompt (design "Prompt-mismatch warning").
   * @throws {NotFoundError} If the dataset, the prompt, or any version does not
   *   exist or belongs to another team. 404 rather than 403 throughout: a 403
   *   would confirm that the id names a real object somewhere.
   * @throws {ValidationError} If `version_ids.length * models.length * datasetExampleCount`
   *   exceeds `MAX_EXPERIMENT_GRID_SIZE` — each cell is a real, paid provider call. The
   *   baseline cell a run adds per model counts, when the baseline is not in `version_ids`.
   * @throws {ValidationError} If `judge_model` is not a model this team has registered, or `judge_model`
   *   or one of `models` (or an agent experiment's agent model) is a free-plan managed model
   *   (evaluations never run on one).
   * @throws {ValidationError} If `judge_prompt_id` is not this team's prompt, or has no committed version.
   */
  async create(teamId: string, createdBy: string | null, dto: CreateExperimentDto): Promise<CreateExperimentResult> {
    const dataset = await this.datasetsRepo.getDatasetById(teamId, dto.dataset_id);
    if (!dataset) throw new NotFoundError('Dataset not found.');

    if (dto.agent_id) return this.createForAgent(teamId, createdBy, dto, dataset._count.examples);

    assertWithinGridCeiling(
      dto.version_ids.length * dto.models.length * dataset._count.examples,
      "experiment's grid",
    );

    // `prompt_id` and `version_ids` arrive in the body, so no route-level check
    // ever sees them. Unverified, a foreign prompt id was written to the row
    // (and an invented one reached Postgres as a raw foreign-key violation, so
    // the caller saw a 500), while a foreign version id sat in `config` until
    // the run resolved the grid and failed with nothing to point at. After the
    // grid ceiling, so an oversized request is turned away before it costs a
    // lookup per version.
    if (dto.prompt_id && !(await this.prompts.findById(dto.prompt_id, teamId))) {
      throw new NotFoundError('Prompt not found.');
    }
    const versionIds = [...new Set(dto.version_ids)];
    if ((await this.promptVersions.countByIdsForTeam(versionIds, teamId)) !== versionIds.length) {
      throw new NotFoundError('Prompt version not found.');
    }

    // A run adds one baseline cell per model when the baseline version is not among
    // `version_ids` (comparing a new version against production, the common case).
    // Count it here too, or an experiment is created that can never be started.
    if (dto.prompt_id) {
      const baselineId = await this.baselineVersionId(teamId, dto.prompt_id, dto.alias);
      if (baselineId && !dto.version_ids.includes(baselineId)) {
        assertWithinGridCeiling(
          (dto.version_ids.length + 1) * dto.models.length * dataset._count.examples,
          "experiment's grid (with its baseline)",
        );
      }
    }

    const promptMismatchWarning = dto.prompt_id
      ? await new DatasetsService(this.datasetsRepo).checkPromptMismatch(dataset.examples, dto.prompt_id, teamId)
      : null;

    await assertModelRegistered(teamId, dto.judge_model);
    await assertNoFreeModels(teamId, dto.models);
    if (dto.judge_prompt_id) await resolveJudgePromptVersion(teamId, dto.judge_prompt_id);

    const config: ExperimentConfig = {
      versionIds: dto.version_ids,
      models: dto.models,
      judgeModel: dto.judge_model,
      ...(dto.judge_prompt_id ? { judgePromptId: dto.judge_prompt_id } : {}),
      ...(dto.alias ? { alias: dto.alias } : {}),
    };
    const created = await this.repo.create(teamId, createdBy, {
      datasetId: dto.dataset_id,
      ...(dto.prompt_id ? { promptId: dto.prompt_id } : {}),
      ...(dto.name ? { name: dto.name } : {}),
      config: config as unknown as Prisma.InputJsonValue,
    });
    return { ...this.toDto(created), ...(promptMismatchWarning ? { promptMismatchWarning } : {}) };
  }

  /**
   * Lists a team's experiments, newest first.
   *
   * @param teamId - Isolation boundary.
   * @returns Array of experiments with their runs.
   */
  async list(teamId: string): Promise<ExperimentDto[]> {
    const rows = await this.repo.list(teamId);
    return rows.map((r) => this.toDto(r));
  }

  /**
   * Gets one experiment with its runs.
   *
   * @param teamId - Isolation boundary.
   * @param id - Experiment UUID.
   * @returns The experiment with its runs.
   * @throws {NotFoundError} If the experiment does not exist or belongs to another team.
   */
  async getById(teamId: string, id: string): Promise<ExperimentDto> {
    const experiment = await this.repo.getById(teamId, id);
    if (!experiment) throw new NotFoundError('Experiment not found.');
    return this.toDto(experiment);
  }

  /**
   * Deletes an experiment and everything under it — its runs and their cells.
   * Refused while any of its runs is still `queued` or `running`: the worker is
   * mid-flight and would keep writing results for a row that no longer exists.
   * Wait for the run to settle, or delete the settled runs individually.
   *
   * A prompt candidate the optimizer drafted is NOT deleted — its `run` link is
   * `SetNull` — so a candidate already promoted to a real prompt version is
   * unaffected.
   *
   * @param teamId - Isolation boundary.
   * @param id - Experiment UUID.
   * @throws {NotFoundError} If the experiment does not exist or belongs to another team.
   * @throws {ConflictError} If one of its runs is still queued or running.
   */
  async deleteById(teamId: string, id: string): Promise<void> {
    const experiment = await this.repo.getById(teamId, id);
    if (!experiment) throw new NotFoundError('Experiment not found.');

    const inFlight = experiment.runs.filter((r) => r.status === 'queued' || r.status === 'running');
    if (inFlight.length > 0) {
      throw new ConflictError(
        'RUN_IN_FLIGHT',
        `This experiment has ${inFlight.length} run${inFlight.length === 1 ? '' : 's'} still queued or running. Wait for ${inFlight.length === 1 ? 'it' : 'them'} to finish, then delete.`,
      );
    }

    await this.repo.deleteById(teamId, id);
  }

  /**
   * An experiment whose single cell is a server-side agent (phase 6). The agent's own
   * prompt alias, model and tools are used, so there are no versions or models to sweep.
   *
   * @throws {NotFoundError} The agent is not this team's.
   * @throws {ValidationError} The judge is not registered, or the judge or the agent's model is a
   *   free-plan managed model.
   */
  private async createForAgent(
    teamId: string,
    createdBy: string | null,
    dto: CreateExperimentDto,
    exampleCount: number,
  ): Promise<CreateExperimentResult> {
    const agent = await new AgentsRepository().findById(teamId, dto.agent_id!);
    if (!agent) throw new NotFoundError('Agent not found.');
    assertWithinGridCeiling(exampleCount, "experiment's grid");
    await assertModelRegistered(teamId, dto.judge_model);
    // The agent's model is the one under test, so it is refused like an experiment's `models`.
    if (agent.model) await assertNoFreeModels(teamId, [agent.model.publicName]);
    if (dto.judge_prompt_id) await resolveJudgePromptVersion(teamId, dto.judge_prompt_id);
    const config: ExperimentConfig = {
      kind: 'agent',
      agentId: agent.id,
      versionIds: [],
      models: [],
      judgeModel: dto.judge_model,
      ...(dto.judge_prompt_id ? { judgePromptId: dto.judge_prompt_id } : {}),
    };
    const created = await this.repo.create(teamId, createdBy, {
      datasetId: dto.dataset_id,
      name: dto.name ?? `${agent.name} eval`,
      config: config as unknown as Prisma.InputJsonValue,
    });
    return this.toDto(created);
  }

  /** Maps a Prisma experiment row (+ runs) to the API DTO. */
  private toDto(row: ExperimentWithRuns): ExperimentDto {
    return {
      id: row.id,
      teamId: row.teamId,
      datasetId: row.datasetId,
      promptId: row.promptId,
      name: row.name,
      config: row.config as unknown as ExperimentConfig,
      createdBy: row.createdBy,
      createdAt: row.createdAt.toISOString(),
      runs: row.runs.map((run) => ({
        id: run.id,
        experimentId: run.experimentId,
        status: run.status,
        startedAt: run.startedAt ? run.startedAt.toISOString() : null,
        endedAt: run.endedAt ? run.endedAt.toISOString() : null,
        error: run.error,
        createdAt: run.createdAt.toISOString(),
        judgeModel: run.judgeModel,
        judgePromptVersionId: run.judgePromptVersionId,
      })),
    };
  }

  /**
   * The version a run of this experiment would use as its baseline today.
   *
   * Mirrors `AliasesService.resolveBaselineVersion`, except that an alias that does not
   * exist yet resolves to null instead of throwing: create accepts one, and run start is
   * where it is refused (with a 404). The baseline can move before a run starts, so run
   * start checks the ceiling again against the grid it actually builds.
   *
   * @param teamId - Isolation boundary.
   * @param promptId - A prompt already verified to belong to `teamId`.
   * @param alias - The experiment's `alias`, or undefined for production / latest.
   * @returns The baseline version id, or null if none would be added.
   */
  private async baselineVersionId(teamId: string, promptId: string, alias?: string): Promise<string | null> {
    if (alias) return (await this.aliasesRepo.findByAlias(promptId, alias))?.versionId ?? null;
    return (await this.aliases.resolveBaselineVersion(teamId, promptId))?.versionId ?? null;
  }
}
