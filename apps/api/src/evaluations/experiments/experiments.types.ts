import { z } from 'zod';
import type { PromptMismatchWarning } from '../datasets/datasets.types';

/** Per-dimension cap on `version_ids`/`models` — a fan-out safety net, see `MAX_EXPERIMENT_GRID_SIZE`. */
export const MAX_EXPERIMENT_DIMENSION = 50;

/**
 * Ceiling on `version_ids.length * models.length * datasetExampleCount` — the
 * total number of paid provider calls one experiment run would enqueue.
 * Enforced by `assertWithinGridCeiling` at experiment create, again at run start
 * (the dataset may have grown, and baseline cells count too) and at optimize start
 * (needs the dataset's example count, not available at schema-parse time). Conservative and tunable later;
 * the point is that *some* ceiling exists.
 */
export const MAX_EXPERIMENT_GRID_SIZE = 2000;

/**
 * Payload for creating an experiment: a dataset to evaluate against, an
 * optional prompt under test, and the (prompt-version × model) grid to sweep.
 * `version_ids` and `models` must each have at least one entry — an
 * experiment with an empty grid has nothing to run — and at most
 * `MAX_EXPERIMENT_DIMENSION`, a per-dimension cost/DoS cap independent of the
 * combined-grid-size check applied later against the dataset's example count.
 */
export const CreateExperimentSchema = z.object({
  dataset_id: z.string().uuid(),
  prompt_id: z.string().uuid().optional(),
  name: z.string().min(1).max(200).optional(),
  // Phase 6: an experiment can target a server-side agent instead of prompt versions.
  // Then `version_ids`, `models` and `prompt_id` are not sent: the agent decides them.
  agent_id: z.string().uuid().optional(),
  version_ids: z.array(z.string().uuid()).max(MAX_EXPERIMENT_DIMENSION).default([]),
  models: z.array(z.string().min(1)).max(MAX_EXPERIMENT_DIMENSION).default([]),
  // Which alias's version is the auto-injected baseline cell (design
  // "Alias-based baseline"). Omitted -> resolveGrid uses the prompt's
  // 'production' alias, falling back to its latest committed version if it
  // has no 'production' alias. No effect when `prompt_id` is omitted (no
  // baseline is ever injected in that case).
  alias: z.string().min(1).optional(),
  // The model that grades every result. Required: the platform has no default
  // judge (no code constant, no env var), so the caller always picks one. A
  // team-registered `GatewayModel.publicName`; checked in the service because
  // the check needs the team.
  judge_model: z
    .string({ required_error: 'judge_model is required: name a model registered under Gateway → Models.' })
    .min(1, 'judge_model must not be empty.')
    .max(200),
  // Optional team prompt that replaces the built-in judge template (issue #578).
  // Omitted -> the built-in judge. Checked in the service: it must be this
  // team's prompt with at least one committed version.
  judge_prompt_id: z.string().uuid().optional(),
}).superRefine((b, ctx) => {
  if (b.agent_id) {
    if (b.version_ids.length || b.models.length || b.prompt_id) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'An agent experiment takes agent_id instead of prompt_id, version_ids and models.' });
    }
    return;
  }
  // Same messages the old per-field `.min(1)` produced, so existing callers see no change.
  if (b.version_ids.length < 1) {
    ctx.addIssue({ code: z.ZodIssueCode.too_small, minimum: 1, inclusive: true, type: 'array', path: ['version_ids'], message: 'Array must contain at least 1 element(s)' });
  }
  if (b.models.length < 1) {
    ctx.addIssue({ code: z.ZodIssueCode.too_small, minimum: 1, inclusive: true, type: 'array', path: ['models'], message: 'Array must contain at least 1 element(s)' });
  }
});

/** Validated create-experiment payload. */
export type CreateExperimentDto = z.infer<typeof CreateExperimentSchema>;

/** Resolved (prompt-variant × model) sweep persisted on `experiments.config`. */
export interface ExperimentConfig {
  /** `'agent'` for an agent experiment (phase 6), `'local'` for a local one; absent for prompt versions. */
  kind?: 'agent' | 'local';
  /** The agent an `'agent'` experiment runs. */
  agentId?: string;
  versionIds: string[];
  models: string[];
  alias?: string;
  /**
   * The judge model, as the caller named it. Optional in the type only because
   * experiments saved before judges were chosen per request have none;
   * `RunsService.startRun` refuses to run those rather than guess one.
   */
  judgeModel?: string;
  /**
   * The team prompt that grades instead of the built-in judge, when the caller
   * chose one. Stored as the prompt, not a version: each run resolves it to
   * the prompt's current `production` (else latest) version and freezes that.
   */
  judgePromptId?: string;
}

/** Response DTO for an experiment run (summary — no results list). */
export interface ExperimentRunDto {
  id: string;
  experimentId: string;
  status: string;
  startedAt: string | null;
  endedAt: string | null;
  error: string | null;
  createdAt: string;
  /** Judge model recorded at run start; null on runs created before it was recorded. */
  judgeModel: string | null;
  /** Custom judge prompt version frozen at run start; null for the built-in judge. */
  judgePromptVersionId: string | null;
}

/**
 * Response DTO for an experiment. `runs` is populated on `getById` (newest
 * first) and omitted (empty array) on `list`/`create`.
 */
export interface ExperimentDto {
  id: string;
  teamId: string;
  datasetId: string;
  promptId: string | null;
  name: string | null;
  config: ExperimentConfig;
  createdBy: string | null;
  createdAt: string;
  runs: ExperimentRunDto[];
}

/** `ExperimentDto` plus the create-time-only prompt-mismatch check (design "Prompt-mismatch warning"). */
export interface CreateExperimentResult extends ExperimentDto {
  promptMismatchWarning?: PromptMismatchWarning;
}
