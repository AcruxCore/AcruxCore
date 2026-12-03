import { Prisma } from '@prisma/client';
import { ExperimentsRepository } from '../experiments/experiments.repository';
import { DatasetsRepository } from '../datasets/datasets.repository';
import { RunsRepository } from './runs.repository';
import { PromptsRepository } from '../../prompts/prompts.repository';
import { AliasesService } from '../../prompts/aliases/aliases.service';
import { VersionsRepository } from '../../prompts/versions/versions.repository';
import { MembersRepository } from '../../teams/members/members.repository';
import {
  getFlowProducer,
  getJudgeQueue,
  getRunsQueue,
  hasUnsettledJudgeJob,
  judgeJobId,
  EVAL_CELLS_QUEUE,
  EVAL_RUNS_QUEUE,
  finalizeJobOpts,
  type JudgeJobData,
} from '../queue';
import { renderedImagesForCell } from './cell.processor';
import { assertWithinGridCeiling } from '../experiments/grid-ceiling';
import { AppError, ConflictError, NotFoundError, ValidationError } from '../../shared/errors';
import { buildRunReport } from './report.aggregate';
import { compareCells, selectNamedScore } from './run-compare.aggregate';
import type { CompareResultRow } from './run-compare.aggregate';
import { deriveGridShape, foldRunScores } from './run-list.aggregate';
import type { ExperimentConfig } from '../experiments/experiments.types';
import type {
  RunDetailDto,
  RunGridCell,
  RunListItemDto,
  RunListQuery,
  RunListResponse,
  RunSnapshotExample,
  StartRunResult,
  RunCellDetailDto,
  RunCompareCellRef,
  RunCompareDto,
  RunCompareQuery,
  RunNamedScore,
  RejudgeRunDto,
  RejudgeRunResult,
} from './runs.types';
import type { RunReport } from './report.types';
import { assertModelRegistered, resolveJudgePromptVersion } from '../judge';
import { AgentsRepository } from '../../agents/agents.repository';
import { AliasesRepository } from '../../prompts/aliases/aliases.repository';

/**
 * Business logic for starting and reading experiment runs: freezes the
 * dataset's examples, resolves the full (prompt-version × model) grid —
 * including an automatic baseline per model, resolved via a named alias, or
 * (when none is given) the prompt's `production` alias, falling back to its
 * latest committed version if there is no `production` alias — persists the
 * run, and enqueues a BullMQ Flow (cell jobs as children of a finalize job).
 */
/**
 * A value from the run's example snapshot, or the live example's when the snapshot has
 * none.
 *
 * Only a missing entry (a legacy snapshot that predates the field) falls back. An
 * explicit `null` is what the run graded with, so it wins over criteria or an expected
 * answer added to the example later.
 *
 * @param frozen - Snapshot values by example id; `undefined` means the field was never stored.
 * @param exampleId - The result's example id.
 * @param live - The live example's value, already defaulted to null.
 * @returns The snapshot value when stored, else `live`.
 */
function snapshotOr<T>(frozen: Map<string, T | undefined>, exampleId: string, live: T): T {
  const value = frozen.get(exampleId);
  return value === undefined ? live : value;
}

export class RunsService {
  constructor(
    private readonly experimentsRepo: ExperimentsRepository,
    private readonly datasetsRepo: DatasetsRepository,
    private readonly runsRepo: RunsRepository,
    private readonly promptsRepo: PromptsRepository,
    private readonly aliasesService: AliasesService,
    private readonly versionsRepo: VersionsRepository,
    private readonly membersRepo: MembersRepository,
  ) {}

  /**
   * Starts a new run for an experiment: freezes the dataset's examples into
   * `exampleSnapshot`, resolves the `grid` (explicit `config.versionIds` ×
   * `config.models`, plus one resolved-baseline cell per model — via
   * `config.alias`, or `production` falling back to the latest committed
   * version when no alias is given — when it is not already covered by an
   * explicit cell), persists the run, and enqueues a
   * BullMQ Flow — one finalize job (parent) with one cell job (child) per
   * `grid × exampleSnapshot` pair.
   *
   * @param teamId - Isolation boundary.
   * @param userId - The acting user's id. Currently unused (no audit event is
   *   recorded for run starts) but kept for interface parity with other
   *   mutating service methods and for future use.
   * @param experimentId - UUID of the experiment to run.
   * @returns The created run's id and its initial `queued` status.
   * @throws {NotFoundError} If the experiment, its dataset, or any explicit
   *   `config.versionIds` entry does not resolve for this team.
   * @throws {ValidationError} If grid cells (baselines included) x examples now exceed
   *   `MAX_EXPERIMENT_GRID_SIZE` — the dataset may have grown since the experiment was made.
   * @throws {ValidationError} If the experiment has no judge model (it predates
   *   per-experiment judges), or its judge model is no longer registered, or
   *   its custom judge prompt was deleted or has no committed version.
   */
  async startRun(teamId: string, userId: string | null, experimentId: string): Promise<StartRunResult> {
    // How many times each cell (one gateway call) is attempted before it is
    // recorded as a terminal error. Default 3; tunable for flakier providers.
    const cellAttempts = Number(process.env.EVAL_CELL_JOB_ATTEMPTS ?? 3);

    const experiment = await this.experimentsRepo.getById(teamId, experimentId);
    if (!experiment) throw new NotFoundError('Experiment not found.');

    // A local experiment's results come from the caller's SDK (phase-5 FAQ Q46);
    // the server has no task to run for it. Checked before the dataset load (no
    // reason to read every example only to refuse) and before the judge check
    // below, whose "created before judges" message would be wrong for it.
    if ((experiment.config as { kind?: string } | null)?.kind === 'local') {
      throw new ConflictError(
        'LOCAL_EXPERIMENT',
        'This is a local experiment: its runs execute your own code through the SDK (experiments.run_local / runLocal), not on the server.',
      );
    }

    const dataset = await this.datasetsRepo.getDatasetById(teamId, experiment.datasetId);
    if (!dataset) throw new NotFoundError('Dataset not found.');

    const exampleSnapshot: RunSnapshotExample[] = dataset.examples.map((example) => ({
      exampleId: example.id,
      input: example.input as Record<string, unknown>,
      criteria: example.criteria,
      history: example.history as unknown as RunSnapshotExample['history'],
      expected: example.expected ?? null,
    }));

    const config = experiment.config as unknown as ExperimentConfig;
    // No default judge exists, so an experiment saved before judges were chosen
    // per request cannot be run: say so now, before a run row or any paid cell
    // call exists, instead of letting every judge job fail in the worker. Also
    // re-checked against the registry, since the model may have been removed
    // since the experiment was created.
    if (!config.judgeModel) {
      throw new ValidationError(
        'This experiment has no judge model — it was created before judges were chosen per experiment. Create a new experiment with a judge_model.',
      );
    }
    await assertModelRegistered(teamId, config.judgeModel);
    const judgeModel = config.judgeModel;
    // A custom judge prompt is resolved to one version now and frozen onto
    // every job, so promoting a new judge version mid-run cannot change how
    // this run grades (FAQ Q5). A prompt deleted since the experiment was
    // created fails here, before a run row or any paid call exists.
    const judgePromptVersionId = config.judgePromptId
      ? await resolveJudgePromptVersion(teamId, config.judgePromptId)
      : undefined;
    const grid = await this.resolveGrid(teamId, experiment.promptId, config);
    // Re-checked here, not only at experiment create: the dataset may have grown
    // since (bulk adds have no total cap), and the baseline cells per model count too.
    assertWithinGridCeiling(grid.length * exampleSnapshot.length, 'run');

    const run = await this.runsRepo.createRun(teamId, experimentId, {
      exampleSnapshot: exampleSnapshot as unknown as Prisma.InputJsonValue,
      grid: grid as unknown as Prisma.InputJsonValue,
      // Recorded so the run-finished email can reach whoever is waiting on it.
      // Null for a team-scoped API key caller, which has no acting user.
      createdBy: userId,
      // Recorded on the run as well as on its jobs, so a finished run still
      // says which judge graded it after the experiment or alias moves on.
      judgeModel,
      judgePromptVersionId: judgePromptVersionId ?? null,
      // The same overall feedback every cell job carries below, frozen on the run
      // too, so a re-judge after the jobs are gone grades with it (issue #639).
      gradingSnapshot: { overallFeedback: dataset.overallFeedback },
    });

    await getFlowProducer().add({
      name: 'finalize',
      queueName: EVAL_RUNS_QUEUE,
      data: { teamId, runId: run.id },
      opts: finalizeJobOpts(grid.length * exampleSnapshot.length),
      children: grid.flatMap((cell) =>
        exampleSnapshot.map((example) => ({
          name: 'cell',
          queueName: EVAL_CELLS_QUEUE,
          data: {
            teamId,
            runId: run.id,
            cellKey: cell.cellKey,
            promptVersionId: cell.promptVersionId,
            ...(cell.agentId ? { agentId: cell.agentId } : {}),
            variantLabel: cell.variantLabel,
            variantKind: cell.variantKind,
            model: cell.model,
            exampleId: example.exampleId,
            // Freeze the dataset-level directive onto the cell job so
            // cell.processor can forward it to the judge job — the judge then
            // grades against this frozen value, not the live mutable dataset
            // (FAQ Q5 reproducibility).
            overallFeedback: dataset.overallFeedback,
            // The experiment's judge, forwarded cell → judge job. The worker
            // has no fallback of its own.
            judgeModel,
            // The frozen custom judge prompt version; absent for the built-in judge.
            ...(judgePromptVersionId ? { judgePromptVersionId } : {}),
          },
          opts: {
            // Retries-with-backoff for flaky provider calls (FAQ Q13): a cell
            // is a single gateway/LLM call, which can fail transiently (rate
            // limit, 5xx, timeout). Retry a few times with exponential backoff
            // before giving the cell up as terminally failed. Tunable via
            // EVAL_CELL_JOB_ATTEMPTS for slower/flakier providers.
            attempts: cellAttempts,
            backoff: { type: 'exponential', delay: 1000 },
            // CRITICAL: without a failure policy, a permanently-failed cell
            // child is never removed from this finalize parent's BullMQ
            // dependency set, so the parent stays in `waiting-children`
            // forever and the run hangs at `queued` (BullMQ only clears a
            // failed child from the parent when one of
            // ignoreDependencyOnFailure / removeDependencyOnFailure /
            // failParentOnFailure is set). `ignoreDependencyOnFailure` is the
            // right choice: one failed cell must NOT fail the whole run — the
            // worker's `'failed'` handler writes a terminal error `eval_result`
            // row, and `processFinalize` counts that row and still finalizes
            // (marking the run `failed` only if EVERY cell errored). There is
            // a benign race where finalize runs before the error row is
            // written, sees fewer results than expected, throws, and self-heals
            // on the finalize job's own retry (see the parent `opts` above).
            ignoreDependencyOnFailure: true,
          },
        })),
      ),
    });

    return { runId: run.id, status: 'queued' };
  }

  /**
   * Lists the team's runs newest-first for the run-history screen, with each
   * run's evaluated dataset/prompt, the shape of its frozen grid, and the
   * scores it produced.
   *
   * The scores are computed on read from `eval_results` (there is no per-run
   * summary table, exactly as with {@link getReport}), so a run still in flight
   * lists the partial numbers it has produced so far rather than nothing.
   *
   * @param teamId - Isolation boundary.
   * @param query - Validated query params: optional `status`/`dataset_id`/
   *   `prompt_id` filters plus `page`/`limit`.
   * @returns The `{ data, total, page, limit }` envelope this platform's list
   *   endpoints share.
   */
  async listRuns(teamId: string, query: RunListQuery): Promise<RunListResponse> {
    const page = await this.runsRepo.listRuns(teamId, {
      ...(query.status ? { status: query.status } : {}),
      ...(query.dataset_id ? { datasetId: query.dataset_id } : {}),
      ...(query.prompt_id ? { promptId: query.prompt_id } : {}),
      page: query.page,
      limit: query.limit,
    });

    // One lookup for every distinct starter on the page, rather than per row.
    // Runs started by a team-scoped API key have no acting user (`createdBy`
    // null) and keep `startedBy: null`.
    const starterIds = [...new Set(page.runs.map((r) => r.createdBy).filter((id): id is string => id !== null))];
    const starters = await this.membersRepo.findEmailsByUserIds(starterIds);
    const starterById = new Map(starters.map((s) => [s.userId, s]));

    const data: RunListItemDto[] = page.runs.map((run) => {
      const scores = foldRunScores(page.aggregates.filter((a) => a.runId === run.id));
      const shape = deriveGridShape(run.grid);
      const starter = run.createdBy ? starterById.get(run.createdBy) : undefined;

      return {
        id: run.id,
        status: run.status,
        kind: run.kind,
        experimentId: run.experimentId,
        experimentName: run.experimentName,
        datasetId: run.datasetId,
        datasetName: run.datasetName,
        promptId: run.promptId,
        promptName: run.promptName,
        variantCount: shape.variantCount,
        modelCount: shape.modelCount,
        exampleCount: run.exampleCount,
        results: scores.results,
        avgScore: scores.avgScore,
        passRate: scores.passRate,
        topVariantLabel: scores.topVariantLabel,
        startedBy: starter ? { id: starter.userId, name: starter.name, email: starter.email } : null,
        createdAt: run.createdAt.toISOString(),
        startedAt: run.startedAt ? run.startedAt.toISOString() : null,
        endedAt: run.endedAt ? run.endedAt.toISOString() : null,
        durationMs:
          run.startedAt && run.endedAt ? run.endedAt.getTime() - run.startedAt.getTime() : null,
      };
    });

    return { data, total: page.total, page: query.page, limit: query.limit };
  }

  /**
   * Reads one run's status/timestamps plus a summary of its produced results.
   *
   * @param teamId - Isolation boundary.
   * @param runId - UUID of the run.
   * @returns The run's status/timestamps, its grid, and a `{ total, succeeded, errored }` results summary.
   * @throws {NotFoundError} If the run does not exist for this team.
   */
  async getRun(teamId: string, runId: string): Promise<RunDetailDto> {
    const [run, header] = await Promise.all([
      this.runsRepo.getRunById(teamId, runId),
      this.runsRepo.getRunHeader(teamId, runId),
    ]);
    if (!run || !header) throw new NotFoundError('Run not found.');

    const grid = run.grid as unknown as RunGridCell[];
    const errored = run.results.filter((r) => r.errorMessage !== null).length;

    return {
      id: run.id,
      kind: run.kind,
      experimentId: run.experimentId,
      datasetId: header.datasetId,
      status: run.status,
      startedAt: run.startedAt ? run.startedAt.toISOString() : null,
      endedAt: run.endedAt ? run.endedAt.toISOString() : null,
      error: run.error,
      optimizerRejections: run.optimizerRejections as string[] | null,
      createdAt: run.createdAt.toISOString(),
      grid,
      exampleCount: (run.exampleSnapshot as unknown[]).length,
      results: {
        total: run.results.length,
        succeeded: run.results.length - errored,
        errored,
      },
    };
  }

  /**
   * Deletes one run and its cells. Refused while the run is still `queued` or
   * `running`: the worker is mid-flight and would keep writing results for a
   * row that no longer exists. The parent experiment is untouched, as are any
   * optimizer candidates the run produced (`prompt_candidates.run` is
   * `SetNull`), so a candidate already promoted to a real version is safe.
   *
   * @param teamId - Isolation boundary.
   * @param runId - UUID of the run to delete.
   * @throws {NotFoundError} If the run does not exist for this team.
   * @throws {ConflictError} If the run is still queued or running.
   */
  async deleteRun(teamId: string, runId: string): Promise<void> {
    const run = await this.runsRepo.getRunById(teamId, runId);
    if (!run) throw new NotFoundError('Run not found.');

    if (run.status === 'queued' || run.status === 'running') {
      throw new ConflictError(
        'RUN_IN_FLIGHT',
        `This run is still ${run.status}. Wait for it to finish, then delete it.`,
      );
    }

    await this.runsRepo.deleteRun(teamId, runId);
  }

  /**
   * Sends a finished run's existing outputs back to the judge, without calling
   * the models under test again (issue #639).
   *
   * The judge is the cheapest step of a run to repeat, and before this it was the
   * only one that could not be repeated alone: a judge outage, an exhausted quota
   * or a wrong judge prompt meant starting a new run and paying for every cell
   * again, with different outputs to compare.
   *
   * Grades with what the run froze at start — its judge model, its judge prompt
   * version, each example's criteria and history, and the overall feedback — so a
   * re-judged score means what a first-time score on that run means. A run created
   * before the overall feedback was frozen on the run reads the dataset's current
   * value instead. The images a cell's model was shown are rebuilt from its
   * template, as `processCell` built them.
   *
   * The run goes back to `running` with a fresh `startedAt` (so the stale-run reaper
   * measures from this pass), the chosen results lose their verdicts, and a finalize
   * job is queued beside the judge jobs; the run settles exactly as a new run does.
   * The finished-run email is not sent again (its dedupe key is the run). If the
   * jobs cannot be queued, the run and the verdicts are put back as they were.
   *
   * @param teamId - Isolation boundary.
   * @param runId - UUID of the run.
   * @param dto - `only_unscored` (default true): limit to results with no score.
   * @returns The run id, its status, and how many results were sent to the judge.
   *   Zero means nothing matched; the run is left exactly as it was.
   * @throws {NotFoundError} If the run does not exist for this team.
   * @throws {ConflictError} `LOCAL_EXPERIMENT` for a local run, which the server
   *   never judged; `RUN_IN_FLIGHT` while the run is queued or running;
   *   `RUN_INCOMPLETE` when some grid cells never produced a result;
   *   `JUDGE_PENDING` while one of the chosen results still has a judge job queued
   *   or retrying.
   * @throws {ValidationError} If the run records no judge model, or that model is
   *   no longer registered.
   */
  async rejudgeRun(teamId: string, runId: string, dto: RejudgeRunDto): Promise<RejudgeRunResult> {
    const run = await this.runsRepo.getRunForRejudge(teamId, runId);
    if (!run) throw new NotFoundError('Run not found.');

    if ((run.experiment.config as { kind?: string } | null)?.kind === 'local') {
      throw new ConflictError(
        'LOCAL_EXPERIMENT',
        'This is a local run: its scores come from your own code through the SDK, so there is no server judge to run again.',
      );
    }
    if (run.status === 'queued' || run.status === 'running') {
      throw new ConflictError(
        'RUN_IN_FLIGHT',
        `This run is still ${run.status}. Wait for it to finish, then re-judge it.`,
      );
    }
    if (!run.judgeModel) {
      throw new ValidationError(
        'This run records no judge model — it was created before judges were recorded on the run. Start a new run instead.',
      );
    }
    // The model may have been removed since the run; say so now rather than let
    // every judge job fail the same way in the worker.
    await assertModelRegistered(teamId, run.judgeModel);

    // Finalize settles a run only once every grid cell has a result. A run that
    // lost cell jobs is short of that, and a re-judge creates no results, so its
    // finalize would wait and then fail the run again after the judge calls were paid.
    const expectedCells =
      (run.grid as unknown[]).length * (run.exampleSnapshot as unknown[]).length;
    const { produced } = await this.runsRepo.countResultProgress(teamId, runId);
    if (produced < expectedCells) {
      throw new ConflictError(
        'RUN_INCOMPLETE',
        `This run has ${produced} of ${expectedCells} results, because some cells never ran. A re-judge grades existing results only. Start a new run instead.`,
      );
    }

    const targets = await this.runsRepo.listRejudgeTargets(teamId, runId, dto.only_unscored);
    if (targets.length === 0) return { runId, status: run.status, rejudging: 0 };

    const resultIds = targets.map((t) => t.id);
    // A result whose old judge job is still queued or waiting to retry would be
    // graded twice, and its job cannot be replaced while it may still run.
    if (await hasUnsettledJudgeJob(resultIds)) {
      throw new ConflictError(
        'JUDGE_PENDING',
        'A judge job for this run is still queued or retrying. Wait for it to settle, then re-judge.',
      );
    }

    const examples = new Map(
      (run.exampleSnapshot as unknown as RunSnapshotExample[]).map((e) => [e.exampleId, e]),
    );
    const frozen = run.gradingSnapshot as { overallFeedback?: string | null } | null;
    const overallFeedback = frozen
      ? frozen.overallFeedback ?? null
      : run.experiment.dataset.overallFeedback ?? null;

    // Built before the run is reopened: a deleted prompt version fails here, with
    // the run still finished and nothing changed.
    const jobs: JudgeJobData[] = [];
    for (const target of targets) {
      const example = examples.get(target.datasetExampleId);
      const images = example
        ? await renderedImagesForCell(
            {
              teamId,
              cellKey: target.variantLabel,
              variantKind: target.variantKind,
              promptVersionId: target.promptVersionId ?? undefined,
              promptCandidateId: target.promptCandidateId ?? undefined,
            },
            example.input,
          )
        : [];
      jobs.push({
        teamId,
        resultId: target.id,
        criteria: example?.criteria ?? null,
        history: (example?.history as JudgeJobData['history']) ?? null,
        overallFeedback,
        judgeModel: run.judgeModel,
        ...(run.judgePromptVersionId ? { judgePromptVersionId: run.judgePromptVersionId } : {}),
        ...(images.length > 0 ? { images } : {}),
      });
    }

    // Judge jobs keep one fixed id per result and are kept after they finish, so
    // the old ones must go first: BullMQ ignores an add whose id still exists.
    // `hasUnsettledJudgeJob` above made sure each one is finished.
    const judgeQueue = getJudgeQueue();
    for (const id of resultIds) {
      await (await judgeQueue.getJob(judgeJobId(id)))?.remove();
    }

    if (!(await this.runsRepo.reopenForRejudge(teamId, runId, resultIds))) {
      // Another request reopened it between the status check and here.
      throw new ConflictError('RUN_IN_FLIGHT', 'This run is already being re-judged.');
    }

    try {
      // One `addBulk` is one Redis transaction: every judge job is queued, or none is.
      await judgeQueue.addBulk(
        jobs.map((job) => ({
          name: 'judge',
          data: job,
          opts: {
            jobId: judgeJobId(job.resultId),
            // Same retry policy as the first judge job (`cell.processor`).
            attempts: Number(process.env.EVAL_JUDGE_JOB_ATTEMPTS ?? 3),
            backoff: { type: 'exponential' as const, delay: 1000 },
          },
        })),
      );
      await getRunsQueue().add('finalize', { teamId, runId }, finalizeJobOpts(jobs.length));
    } catch (err) {
      // Put the run back as it was, so a failed re-judge loses no scores. A judge
      // job that was queued is removed first, so it cannot write onto the
      // restored run; one that already started keeps the verdict it writes.
      for (const id of resultIds) {
        await (await judgeQueue.getJob(judgeJobId(id)).catch(() => undefined))?.remove().catch(() => undefined);
      }
      await this.runsRepo.restoreAfterFailedRejudge(
        teamId,
        runId,
        { status: run.status, startedAt: run.startedAt, endedAt: run.endedAt, error: run.error },
        targets.map(({ id, score, passed, reason, judgeTraceId }) => ({ id, score, passed, reason, judgeTraceId })),
      );
      throw err;
    }

    return { runId, status: 'running', rejudging: jobs.length };
  }

  /**
   * Builds the comparison report for a run: the full (variant × model)
   * matrix of per-cell averages, each non-baseline cell's regression delta
   * vs. the same-model production-baseline cell, a leaderboard, and an
   * advisory winner. Computed on read from the run's `eval_result` rows via
   * the pure `buildRunReport` aggregator (E5 Task 1) — there is no dedicated
   * report table, so a run still mid-flight (some grid cells not yet
   * produced/judged) returns a partial report rather than an error.
   *
   * @param teamId - Isolation boundary.
   * @param runId - UUID of the run.
   * @returns The computed {@link RunReport}.
   * @throws {NotFoundError} If the run does not exist for this team.
   */
  async getReport(teamId: string, runId: string): Promise<RunReport> {
    const data = await this.runsRepo.getRunWithResults(teamId, runId);
    if (!data) throw new NotFoundError('Run not found.');

    // `!= null`, not `!== null`: an optimizer candidate cell has no promptVersionId at
    // all, and an undefined id in the `in` list makes Prisma throw.
    const versionIds = data.grid.map((c) => c.promptVersionId).filter((id): id is string => id != null);
    const versionNumbers = await this.runsRepo.findVersionNumbers(teamId, [...new Set(versionIds)]);
    return {
      ...buildRunReport({
        run: { id: data.id, status: data.status, grid: data.grid },
        results: data.results,
        versionNumbers,
      }),
      judge: { model: data.judgeModel, promptVersionId: data.judgePromptVersionId },
      optimizerRejections: data.optimizerRejections,
    };
  }

  /**
   * Drills into one grid cell's per-example outputs, judge reasoning, and
   * traces.
   *
   * @param teamId - Isolation boundary.
   * @param runId - UUID of the run.
   * @param cellKey - The cell's `${variantLabel}|${model}` key — the same
   *   format `resolveGrid` mints into `ExperimentRun.grid[].cellKey` — already
   *   url-decoded by the controller.
   * @returns The cell's per-example rows (empty if the cell has produced
   *   nothing yet, or `cellKey` does not match any grid cell).
   * @throws {NotFoundError} If the run does not exist for this team.
   */
  async getCell(teamId: string, runId: string, cellKey: string): Promise<RunCellDetailDto> {
    const run = await this.runsRepo.getRunById(teamId, runId);
    if (!run) throw new NotFoundError('Run not found.');

    // cellKey is always `${variantLabel}|${model}` (RunsService.resolveGrid).
    // variantLabel itself never contains '|' ('v<N>' or 'production'), so
    // splitting on the first occurrence and rejoining the remainder handles
    // a model name that (hypothetically) contained one too.
    const [variantLabel, ...modelParts] = cellKey.split('|');
    const model = modelParts.join('|');

    const rows = await this.runsRepo.getCellResults(teamId, runId, variantLabel ?? '', model);

    // Show the criteria the run was actually GRADED against — the value frozen
    // into the snapshot at run-start — not the (possibly since-edited) live
    // dataset value. Falls back to the live value for runs created before the
    // snapshot carried criteria (or if an example isn't in the snapshot).
    const snapshot = run.exampleSnapshot as unknown as RunSnapshotExample[];
    const frozenInput = new Map(snapshot.map((e) => [e.exampleId, e.input]));
    const frozenCriteria = new Map(snapshot.map((e) => [e.exampleId, e.criteria]));
    const frozenHistory = new Map(snapshot.map((e) => [e.exampleId, e.history]));
    const frozenExpected = new Map(snapshot.map((e) => [e.exampleId, e.expected]));

    return {
      cellKey,
      variantLabel: variantLabel ?? '',
      model,
      examples: rows.map((row) => ({
        exampleId: row.datasetExampleId,
        // The snapshot first: it is what the run saw, and it outlives the live example.
        input: frozenInput.get(row.datasetExampleId) ?? (row.example?.input as Record<string, unknown> | undefined) ?? {},
        criteria: snapshotOr(frozenCriteria, row.datasetExampleId, row.example?.criteria ?? null),
        history: frozenHistory.get(row.datasetExampleId) ?? null,
        output: row.output,
        errorMessage: row.errorMessage,
        score: row.score,
        passed: row.passed,
        reason: row.reason,
        traceId: row.traceId,
        judgeTraceId: row.judgeTraceId,
        expected: snapshotOr(frozenExpected, row.datasetExampleId, row.example?.expected ?? null),
        scores: namedScores(row.scores),
      })),
    };
  }

  /**
   * Puts two grid cells side by side, one row per dataset example, and counts which
   * examples a change fixed or broke. A cell's average can stay flat while it fixes some
   * examples and breaks others; this is the read that shows it (issue #588).
   *
   * Both cells must come from runs over the same dataset, because examples are matched by
   * dataset example id. The two cells may sit in one run (v1 against v2) or in two.
   *
   * @param teamId - Isolation boundary; both runs must belong to it.
   * @param runId - UUID of the run holding the base cell.
   * @param query - `base_cell`, `target_cell`, and an optional `target_run_id` (defaults
   *   to `runId`). Cell keys are `${variantLabel}|${model}`, as in the run's grid.
   * @returns Both cells' identities, a count per change, and the paired examples.
   * @throws {NotFoundError} If either run is not this team's, or a cell key is not in its
   *   run's grid.
   * @throws {AppError} 400 `DATASET_MISMATCH` if the two runs graded different datasets.
   */
  async compareCells(teamId: string, runId: string, query: RunCompareQuery): Promise<RunCompareDto> {
    const targetRunId = query.target_run_id ?? runId;
    const [baseRun, targetRun] = await Promise.all([
      this.runsRepo.getRunHeader(teamId, runId),
      targetRunId === runId ? null : this.runsRepo.getRunHeader(teamId, targetRunId),
    ]);
    if (!baseRun) throw new NotFoundError('Run not found.');
    const target = targetRunId === runId ? baseRun : targetRun;
    if (!target) throw new NotFoundError('Target run not found.');
    if (baseRun.datasetId !== target.datasetId) {
      throw new AppError('The two runs graded different datasets, so their examples cannot be paired.', 400, 'DATASET_MISMATCH');
    }

    const baseCell = this.findGridCell(baseRun.grid, query.base_cell, baseRun.id);
    const targetCell = this.findGridCell(target.grid, query.target_cell, target.id);

    const [baseRows, targetRows] = await Promise.all([
      this.compareRows(teamId, baseRun.id, baseCell, baseRun.exampleSnapshot),
      this.compareRows(teamId, target.id, targetCell, target.exampleSnapshot),
    ]);
    const scoreNames = [...new Set([...baseRows, ...targetRows].flatMap((r) => r.scores.map((s) => s.name)))];
    const score = query.score ?? null;
    if (score && !scoreNames.includes(score)) {
      // Its own code, so the dashboard can tell a stale score filter from a stale cell key.
      throw new AppError(`Neither cell has a score named "${score}".`, 404, 'SCORE_NOT_FOUND');
    }
    const pick = (rows: CompareResultRow[]): CompareResultRow[] => (score ? rows.map((r) => selectNamedScore(r, score)) : rows);
    return {
      base: baseCell,
      target: targetCell,
      score,
      scoreNames,
      ...compareCells(pick(baseRows), pick(targetRows)),
    };
  }

  /** Finds a cell in a run's frozen grid, or throws 404 naming the missing key. */
  private findGridCell(grid: Prisma.JsonValue, cellKey: string, runId: string): RunCompareCellRef {
    const cell = (grid as unknown as RunGridCell[]).find((c) => c.cellKey === cellKey);
    if (!cell) throw new NotFoundError(`Cell "${cellKey}" is not in run ${runId}.`);
    return { runId, cellKey: cell.cellKey, variantLabel: cell.variantLabel, model: cell.model };
  }

  /**
   * One cell's results in the shape the compare pairing reads, with the criteria the run
   * was graded against (frozen at run start), as {@link getCell} shows them.
   */
  private async compareRows(
    teamId: string,
    runId: string,
    cell: RunCompareCellRef,
    snapshotJson: Prisma.JsonValue,
  ): Promise<CompareResultRow[]> {
    const rows = await this.runsRepo.getCellResults(teamId, runId, cell.variantLabel, cell.model);
    const snapshot = snapshotJson as unknown as RunSnapshotExample[];
    const frozenInput = new Map(snapshot.map((e) => [e.exampleId, e.input]));
    const frozenCriteria = new Map(snapshot.map((e) => [e.exampleId, e.criteria]));
    const frozenExpected = new Map(snapshot.map((e) => [e.exampleId, e.expected]));
    return rows.map((row) => ({
      datasetExampleId: row.datasetExampleId,
      input: frozenInput.get(row.datasetExampleId) ?? (row.example?.input as Record<string, unknown> | undefined) ?? {},
      criteria: snapshotOr(frozenCriteria, row.datasetExampleId, row.example?.criteria ?? null),
      expected: snapshotOr(frozenExpected, row.datasetExampleId, row.example?.expected ?? null),
      scores: namedScores(row.scores),
      output: row.output,
      errorMessage: row.errorMessage,
      score: row.score,
      passed: row.passed,
      reason: row.reason,
      traceId: row.traceId,
    }));
  }

  /**
   * The one cell of an agent experiment (phase 6), labelled with the agent's name. Its
   * model is the agent's override, or the default model of the version its prompt alias
   * serves now; the run itself re-resolves it, this only labels the cell.
   *
   * @throws {NotFoundError} The agent was deleted since the experiment was created.
   */
  private async agentCell(teamId: string, agentId: string): Promise<RunGridCell> {
    const agent = await new AgentsRepository().findById(teamId, agentId);
    if (!agent) throw new NotFoundError('Agent not found. It may have been deleted since this experiment was created.');
    const target = agent.model
      ? null
      : await new AliasesRepository().findByPromptName(teamId, agent.prompt.name, agent.promptAlias);
    const model = agent.model?.publicName ?? target?.model ?? 'prompt default';
    return {
      cellKey: `${agent.name}|${model}`,
      variantKind: 'agent',
      agentId: agent.id,
      variantLabel: agent.name,
      model,
      isProductionBaseline: false,
    };
  }

  /**
   * Resolves the full (prompt-version × model) grid for a run: one cell per
   * explicit `config.versionIds × config.models` pair, plus — when the
   * experiment names a `promptId` that resolves for this team — one
   * additional baseline cell per model for the resolved comparison baseline
   * (`config.alias`'s current version, or — when `config.alias` is omitted —
   * `production`'s current version, falling back to the prompt's latest
   * committed version if it has no `production` alias; see
   * `AliasesService.resolveBaselineVersion`), unless that version id is
   * already among `config.versionIds`. Every explicit version id is verified
   * to belong to `teamId` before being placed in the grid — a queue payload
   * must never carry an id from another team (the same defense-in-depth rule
   * `processCell` enforces on the consuming side).
   *
   * @param teamId - Isolation boundary.
   * @param promptId - The experiment's prompt under test, or null if none was set.
   * @param config - The experiment's resolved sweep (`versionIds`, `models`, optional `alias`).
   * @returns The resolved grid cells (explicit + baseline).
   * @throws {NotFoundError} If an explicit version id does not resolve for this team.
   */
  private async resolveGrid(
    teamId: string,
    promptId: string | null,
    config: ExperimentConfig,
  ): Promise<RunGridCell[]> {
    if (config.kind === 'agent') return [await this.agentCell(teamId, config.agentId!)];
    const cells: RunGridCell[] = [];

    // Resolve the run's comparison baseline up front, so an explicit cell
    // that *is* the baseline version can be flagged as such (see
    // RunGridCell.isProductionBaseline). Null if no prompt is set, or the
    // prompt has no committed versions yet and no alias was requested.
    let baselineVersionId: string | null = null;
    let baselineLabel = 'production';
    if (promptId) {
      const prompt = await this.promptsRepo.findById(promptId, teamId);
      if (prompt) {
        const baseline = await this.aliasesService.resolveBaselineVersion(teamId, promptId, config.alias);
        if (baseline) {
          baselineVersionId = baseline.versionId;
          baselineLabel = baseline.alias ?? `v${baseline.versionNumber}`;
        }
      }
    }

    for (const versionId of config.versionIds) {
      const version = await this.versionsRepo.findByIdForTeam(versionId, teamId);
      if (!version) throw new NotFoundError(`Prompt version ${versionId} not found.`);

      const variantLabel = `v${version.versionNumber}`;
      for (const model of config.models) {
        cells.push({
          cellKey: `${variantLabel}|${model}`,
          variantKind: 'version',
          promptVersionId: versionId,
          variantLabel,
          model,
          // An explicitly-listed version that happens to be the resolved
          // baseline IS the baseline, even though it is labeled v<N>.
          isProductionBaseline: versionId === baselineVersionId,
        });
      }
    }

    // Add a dedicated baseline cell per model only when the baseline version
    // is not already covered by an explicit cell above.
    if (baselineVersionId && !config.versionIds.includes(baselineVersionId)) {
      for (const model of config.models) {
        cells.push({
          cellKey: `${baselineLabel}|${model}`,
          variantKind: 'version',
          promptVersionId: baselineVersionId,
          variantLabel: baselineLabel,
          model,
          isProductionBaseline: true,
        });
      }
    }

    return cells;
  }
}

/** Reads a result's stored named scores; a server-side result (null column) has none. */
function namedScores(value: Prisma.JsonValue | null): RunNamedScore[] {
  return Array.isArray(value) ? (value as unknown as RunNamedScore[]) : [];
}
