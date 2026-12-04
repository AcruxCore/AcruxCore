import { randomUUID } from 'node:crypto';
import { getJudgeQueue, judgeJobId, evalCallDeadlineMs, type CellJobData } from '../queue';
import { RunsRepository } from './runs.repository';
import { VersionsRepository } from '../../prompts/versions/versions.repository';
import { OptimizeRepository } from '../optimize/optimize.repository';
import { renderMessages } from '../../prompts/versions/nunjucks.utils';
import type { MessageInput, RenderedMessage } from '../../prompts/versions/nunjucks.utils';
import { sanitizeForReplay } from '../datasets/history.builder';
import { GatewayService } from '../../gateway/completions/gateway.service';
import { GatewayRepository } from '../../gateway/completions/gateway.repository';
import { ConnectionsRepository } from '../../gateway/connections/connections.repository';
import type { GatewayCallContext } from '../../gateway/completions/completions.types';
import type { ChatMessage, ImageContentPart } from '../../gateway/providers/types';
import { UnrecoverableError } from 'bullmq';
import { imagePartsOf } from '../../gateway/completions/rendered-images';
import { freeModelRefusal } from './free-model-refusal';
import { AppError, NotFoundError, ProviderPermanentError, ProviderTimeoutError, ValidationError } from '../../shared/errors';
import { AgentRunner } from '../../agents/runs/agent-runner';

const runsRepo = new RunsRepository();
const versionsRepo = new VersionsRepository();
const optimizeRepo = new OptimizeRepository();
// Same construction as gateway.router.ts's module-level instance — reused here
// so eval calls go through the identical DI wiring (budgets/cache/cost ledger).
const gateway = new GatewayService(new GatewayRepository(), new ConnectionsRepository());
const agentRunner = new AgentRunner();

/** One frozen example inside `ExperimentRun.exampleSnapshot` (design §"Data model"). */
interface SnapshotExample {
  exampleId: string;
  input: Record<string, unknown>;
  criteria: string | null;
  /** Prior-turn history frozen at run-start (FAQ Q19), or null. */
  history: ChatMessage[] | null;
}

/**
 * Splices a reconstructed session history in before a rendered template's
 * new turn: any leading `system` message(s) from `rendered` come first (a
 * version's system prompt must not repeat once per turn), then `history`,
 * then the rest of `rendered` (the new turn). Returns `rendered` unchanged,
 * cast to `ChatMessage[]`, when `history` is null/empty — a cell with no
 * history sends exactly what it sends today.
 *
 * The history is run through `sanitizeForReplay` first. Build-time already
 * does this, but a hand-authored `history` never passed through it and neither
 * did rows frozen into a snapshot before it existed, and this is the one place
 * where a half tool round trip stops being data and becomes a provider 400
 * that fails the cell.
 *
 * @param rendered - The template's rendered messages for this cell's new turn.
 * @param history - The frozen prior-turn history, or null.
 * @returns The final message array to send to the gateway.
 */
function spliceHistory(rendered: RenderedMessage[], history: ChatMessage[] | null | undefined): ChatMessage[] {
  const replayable = history ? sanitizeForReplay(history) : [];
  if (replayable.length === 0) return rendered as ChatMessage[];

  const leadingSystemCount = rendered.findIndex((m) => m.role !== 'system');
  const splitAt = leadingSystemCount === -1 ? rendered.length : leadingSystemCount;
  const leadingSystem = rendered.slice(0, splitAt) as ChatMessage[];
  const rest = rendered.slice(splitAt) as ChatMessage[];
  return [...leadingSystem, ...replayable, ...rest];
}

/**
 * Resolves the message template a cell job should render, dispatching on
 * `data.variantKind` (E6 Task 4): a `'candidate'` cell renders from
 * `prompt_candidates.messages` (an optimizer-drafted rewrite, never promoted
 * to a real `PromptVersion`); any other cell (`'version'` — an explicit
 * version or the production baseline) renders from `PromptVersion.messages`
 * as before. Both lookups are team-scoped so a queue payload can never read
 * another team's template.
 *
 * Exported for the re-judge path (issue #639), which rebuilds the images a
 * finished cell's model was shown from the same template.
 *
 * @param data - The cell job payload, or the same fields read off a result row.
 * @returns The unrendered OpenAI-shaped message template.
 * @throws {NotFoundError} If the discriminated id (`promptCandidateId` or
 *   `promptVersionId`) is missing, or the row it names does not exist or
 *   belongs to a different team than `data.teamId`.
 */
export async function resolveCellMessages(
  data: Pick<CellJobData, 'teamId' | 'cellKey' | 'variantKind' | 'promptVersionId' | 'promptCandidateId'>,
): Promise<MessageInput[]> {
  if (data.variantKind === 'candidate') {
    if (!data.promptCandidateId) {
      throw new NotFoundError(`Cell ${data.cellKey} is variantKind 'candidate' but carries no promptCandidateId`);
    }
    // Team-scoped lookup, same reasoning as the version branch below:
    // promptCandidateId arrives from a queue payload, so it must be verified
    // as belonging to data.teamId before its content is rendered and sent
    // through the gateway under this team's budget.
    const candidate = await optimizeRepo.getCandidateById(data.teamId, data.promptCandidateId);
    if (!candidate) {
      throw new NotFoundError(`Prompt candidate ${data.promptCandidateId} not found`);
    }
    return candidate.messages as unknown as MessageInput[];
  }

  if (!data.promptVersionId) {
    throw new NotFoundError(`Cell ${data.cellKey} is variantKind '${data.variantKind}' but carries no promptVersionId`);
  }

  // Team-scoped lookup (not versionsRepo.findById, which is a global by-id
  // query): promptVersionId arrives from a queue payload, so it must be
  // verified as belonging to data.teamId before its content is rendered and
  // sent through the gateway under this team's budget — a cross-team id is
  // treated identically to "doesn't exist for this team" (established
  // pattern used by datasets/experiments repositories).
  const version = await versionsRepo.findByIdForTeam(data.promptVersionId, data.teamId);
  if (!version) {
    throw new NotFoundError(`Prompt version ${data.promptVersionId} not found`);
  }
  return version.messages as unknown as MessageInput[];
}

/**
 * Executes one eval cell: renders the cell's message template (a
 * `PromptVersion`'s for a `'version'` cell, or a `PromptCandidate`'s for a
 * `'candidate'` cell drafted by the optimizer — E6 Task 4) with the frozen
 * example's `input` variables, calls the gateway in-process (so budgets, rate
 * limits, and the cost ledger apply exactly like live traffic — FAQ Q1/Q16),
 * and records the produced output + originating trace.
 *
 * The gateway call context is minted with a fresh `traceId` up front. This is
 * necessary because `GatewayResult` does not carry the trace id it produced
 * (only `requestId`, the `gateway_requests` row id) — but the trace-recording
 * hook (`recordGatewaySpan`) honors a caller-supplied `ctx.traceId` as the new
 * trace's primary key when no trace with that id exists yet (the same
 * "caller-supplied traceId becomes the row PK when absent" contract used by
 * the SDK trace-ingestion endpoint), so generating it here and threading it
 * through is sufficient to know the resulting trace id without a lookup.
 *
 * After the produced `eval_result` row is written, enqueues a judge job
 * (`EVAL_JUDGE_QUEUE`, Task 4) carrying the new row's id so `JudgeService`
 * scores it out-of-band — this function itself never calls the judge model.
 *

 * @param data - The cell job payload (`CellJobData`, Task 2): identifies the
 *   run, the example, the prompt version or candidate, and the model for
 *   this one cell.
 * @throws {NotFoundError} If the run, its snapshot entry for `data.exampleId`,
 *   or the prompt version/candidate cannot be found — including when it
 *   exists but belongs to a different team than `data.teamId` (treated
 *   identically to "doesn't exist" to prevent cross-tenant reads).
 * @throws {UnrecoverableError} When the gateway refuses the request as invalid
 *   (`ValidationError`), refuses a free-plan model (`FREE_MODEL_NOT_ALLOWED: …`, see
 *   {@link freeModelRefusal}), or the provider failure is permanent (`ProviderPermanentError`),
 *   which no retry can change; see {@link isTerminalCellFailure}. Also when the call
 *   times out on the gateway's own clock (`ProviderTimeoutError` without `upstreamReplied`: the gateway's deadline, or `evalCallDeadlineMs()`
 *   when an operator set one): a retry would hold a shared worker slot for another
 *   full deadline.
 * @throws Rethrows any other error from `renderMessages` or `GatewayService.complete`
 *   unchanged so BullMQ retries the job. Terminal-failure recording
 *   (`writeResultError`) is the worker's failed-job handler's job (Task 6),
 *   not this function's — it must never swallow an error itself.
 */
export async function processCell(data: CellJobData): Promise<void> {
  const run = await runsRepo.getRunById(data.teamId, data.runId);
  if (!run) {
    throw new NotFoundError(`Experiment run ${data.runId} not found`);
  }

  // First cell to reach here flips the run queued → running and stamps
  // startedAt; every later cell is a no-op (markRunning guards on
  // status: 'queued'). Done before any gateway work so the run reflects
  // "running" as soon as real execution begins, not only once it finalizes.
  await runsRepo.markRunning(data.runId);

  const snapshot = run.exampleSnapshot as unknown as SnapshotExample[];
  const example = snapshot.find((e) => e.exampleId === data.exampleId);
  if (!example) {
    throw new NotFoundError(`Example ${data.exampleId} not found in run ${data.runId}'s snapshot`);
  }

  if (data.variantKind === 'agent') {
    const produced = await runAgentCell(data, example);
    const result = await runsRepo.writeResult({
      teamId: data.teamId,
      experimentRunId: data.runId,
      datasetExampleId: data.exampleId,
      variantKind: 'agent',
      agentId: data.agentId,
      variantLabel: data.variantLabel,
      model: data.model,
      output: produced.output,
      traceId: produced.traceId,
    });
    await enqueueJudge(data, example, result.id, []);
    return;
  }

  const messages = await resolveCellMessages(data);
  const rendered = await renderMessages(messages, example.input);
  // `gateway.complete` checks these URLs; the judge job only needs the parts it was shown.
  const images = imagePartsOf(rendered);
  const finalMessages = spliceHistory(rendered, example.history);

  const traceId = randomUUID();
  // The gateway's own deadline, unless an operator set a shorter one for eval calls
  // (EVAL_CALL_DEADLINE_MS): this call holds a worker slot every team shares.
  const ctx: GatewayCallContext = { teamId: data.teamId, traceId, chainDeadlineMs: evalCallDeadlineMs() };

  let gatewayResult: Awaited<ReturnType<GatewayService['complete']>>;
  try {
    gatewayResult = await gateway.complete(ctx, { model: data.model, messages: finalMessages });
  } catch (err) {
    // A request the gateway refuses (a bad image URL in the example, say), or a provider failure
    // no retry can fix (a refused key, issue #737), fails the same way on every retry. So the
    // cell fails now instead of after EVAL_CELL_JOB_ATTEMPTS tries, each one a gateway row and
    // a red trace.
    if (err instanceof ValidationError || err instanceof ProviderPermanentError) {
      throw new UnrecoverableError(err.message);
    }
    const refused = freeModelRefusal(err);
    if (refused) throw refused;
    // A timeout on the gateway's own clock has already held a shared worker slot for the
    // whole deadline, and the upstream that set its pace may be the team's own server.
    // Retrying would hand that upstream the slot again, so the cell fails now. A 504 the
    // provider sent back itself held nothing, so it is retried like any passing failure.
    if (err instanceof ProviderTimeoutError && !err.upstreamReplied) {
      throw new UnrecoverableError(err.message);
    }
    throw err;
  }
  const output = gatewayResult.body.choices[0]?.message.content ?? '';

  const result = await runsRepo.writeResult({
    teamId: data.teamId,
    experimentRunId: data.runId,
    datasetExampleId: data.exampleId,
    variantKind: data.variantKind,
    ...(data.variantKind === 'candidate'
      ? { promptCandidateId: data.promptCandidateId }
      : { promptVersionId: data.promptVersionId }),
    variantLabel: data.variantLabel,
    model: data.model,
    output,
    traceId,
  });

  await enqueueJudge(data, example, result.id, images);
}

/**
 * Queues the judge job for one produced result, freezing its grading inputs (see the
 * comments inside). Shared by prompt-version cells and agent cells.
 *
 * @param data - The cell job.
 * @param example - The example's frozen snapshot entry.
 * @param resultId - The `eval_result` row to score.
 * @param images - Image parts the model was shown, for a vision judge.
 */
async function enqueueJudge(
  data: CellJobData,
  example: SnapshotExample,
  resultId: string,
  images: ImageContentPart[],
): Promise<void> {
  await getJudgeQueue().add(
    'judge',
    {
      teamId: data.teamId,
      resultId,
      // Freeze the grading inputs into the judge job: the per-example
      // `criteria` from this run's snapshot, and the run-level `overallFeedback`
      // frozen onto the cell job at run-start. The judge grades against these
      // instead of re-reading the live (mutable) dataset, so editing a
      // criterion or the overall feedback mid-run — or after it — can no longer
      // change what a given result was scored against (FAQ Q5 reproducibility).
      criteria: example.criteria,
      history: example.history,
      overallFeedback: data.overallFeedback ?? null,
      // The caller's chosen judge, carried as-is. Absent only on a job queued
      // before judges were chosen per run; the judge refuses those.
      ...(data.judgeModel ? { judgeModel: data.judgeModel } : {}),
      // The run's frozen custom judge prompt version, when it has one.
      ...(data.judgePromptVersionId ? { judgePromptVersionId: data.judgePromptVersionId } : {}),
      // The same image(s) the model saw, so a vision judge can check its answer against them.
      ...(images.length > 0 ? { images } : {}),
    },
    {
      // Retries-with-backoff for the judge's own (flaky) gateway call — the same
      // rationale, and same default, as the cell job's `EVAL_CELL_JOB_ATTEMPTS`
      // (FAQ Q13). Without this the judge got a single attempt: one transient
      // 429/5xx permanently lost a cell's score (the worker's `'failed'` handler
      // wrote a terminal "judge call failed" marker on the first failure).
      // `JudgeService.scoreResult` rethrows gateway errors, so BullMQ retries them.
      // Named after the result, so finalize can ask for this job's state directly
      // rather than reading the whole judge queue (issue #591).
      jobId: judgeJobId(resultId),
      attempts: Number(process.env.EVAL_JUDGE_JOB_ATTEMPTS ?? 3),
      backoff: { type: 'exponential', delay: 1000 },
    },
  );
}

/**
 * Runs one agent cell (phase 6): the example's `input.message` is the user turn, its other
 * keys are prompt variables, and its `history` the earlier turns.
 *
 * @param data - The cell job; `agentId` must be set.
 * @param example - The example's frozen snapshot entry.
 * @returns The agent's final answer and its run's trace id.
 * @throws {UnrecoverableError} The example has no `message`, the run was refused before
 *   it started (a 4xx such as a client tool or a missing variable), or the run failed:
 *   a retry would start another paid agent run that fails the same way.
 */
async function runAgentCell(data: CellJobData, example: SnapshotExample): Promise<{ output: string; traceId: string | undefined }> {
  if (!data.agentId) throw new UnrecoverableError(`Cell ${data.cellKey} is an agent cell but carries no agentId`);
  const { message, ...variables } = example.input;
  if (typeof message !== 'string' || message.trim() === '') {
    throw new UnrecoverableError('Agent datasets need an input.message: the user turn the agent answers.');
  }
  let run: Awaited<ReturnType<AgentRunner['run']>>;
  try {
    run = await agentRunner.run(
      data.teamId,
      data.agentId,
      { message, variables, history: example.history ?? [] },
      { source: 'eval', gateway: { teamId: data.teamId, chainDeadlineMs: evalCallDeadlineMs() } },
    );
  } catch (err) {
    const refused = freeModelRefusal(err);
    if (refused) throw refused;
    if (err instanceof AppError && err.statusCode < 500) throw new UnrecoverableError(err.message);
    throw err;
  }
  if (run.status === 'failed') {
    throw new UnrecoverableError(`Agent run failed: ${run.error?.message ?? 'unknown error'}`);
  }
  return { output: run.output ?? '', traceId: run.traceId ?? undefined };
}

/**
 * The image parts a cell's model was shown: its template rendered against the
 * example's input, as `processCell` renders it. Rendering is deterministic, so a
 * re-judge (issue #639) gets the same images the first judge job carried without
 * a copy of them being stored anywhere.
 *
 * @param data - The cell's team and the fields that locate its template.
 * @param input - The example's frozen input variables.
 * @returns The image parts, or an empty array for a text-only or agent cell.
 * @throws {NotFoundError} If the cell's prompt version or candidate is gone.
 */
export async function renderedImagesForCell(
  data: Pick<CellJobData, 'teamId' | 'cellKey' | 'variantKind' | 'promptVersionId' | 'promptCandidateId'>,
  input: Record<string, unknown>,
): Promise<ImageContentPart[]> {
  // An agent cell renders no template of its own here (the agent run did that), and its
  // judge job carried no images either.
  if (data.variantKind === 'agent') return [];
  return imagePartsOf(await renderMessages(await resolveCellMessages(data), input));
}

/**
 * Decides whether a failed eval job is final, so the worker writes its error row now. The
 * cell, judge and optimize workers all use it.
 *
 * BullMQ does not retry an `UnrecoverableError`, but the job still reports fewer attempts made
 * than allowed. A handler that only compared the two counts waited for retries that never came,
 * and the cell, and with it the run, never finished.
 *
 * @param attemptsMade - `job.attemptsMade` when the `'failed'` event fires.
 * @param attempts - `job.opts.attempts`, the most tries the job is allowed.
 * @param error - The error the job failed with.
 * @returns True when no further attempt will run.
 */
export function isTerminalCellFailure(attemptsMade: number, attempts: number, error: Error): boolean {
  return error instanceof UnrecoverableError || error.name === 'UnrecoverableError' || attemptsMade >= attempts;
}
