import { z } from 'zod';
import { pageParam } from '../../shared/validation';

/** Match conditions for an online-eval rule, all ANDed. Empty matches every `llm` span. */
export const EvalRuleFilterSchema = z
  .object({
    promptId: z.string().uuid().optional(),
    promptAlias: z.string().min(1).max(200).optional(),
    model: z.string().min(1).max(200).optional(),
    tags: z.array(z.string().min(1).max(100)).max(20).optional(),
    sessionOnly: z.boolean().optional(),
  })
  .strict();
export type EvalRuleFilter = z.infer<typeof EvalRuleFilterSchema>;

export const CreateEvalRuleSchema = z.object({
  name: z.string().min(1).max(200),
  criteria: z.string().min(1, 'criteria must not be empty').max(5000),
  /** A registered `GatewayModel.publicName` for the team — validated in the service, not here. */
  judgeModel: z.string().min(1, 'judgeModel is required').max(200),
  /** A team Prompt to use as the judge template instead of the built-in one. Null/omitted = built-in judge. */
  judgePromptId: z.string().uuid().nullable().optional(),
  sampleRate: z.number().min(0.01).max(1).default(0.1),
  dailyLimit: z.number().int().positive().nullable().optional().default(500),
  alertBelow: z.number().int().min(0).max(100).nullable().optional(),
  filter: EvalRuleFilterSchema.default({}),
  enabled: z.boolean().default(true),
});
export type CreateEvalRuleDto = z.infer<typeof CreateEvalRuleSchema>;

export const UpdateEvalRuleSchema = z.object({
  name: z.string().min(1).max(200).optional(),
  enabled: z.boolean().optional(),
  criteria: z.string().min(1).max(5000).optional(),
  judgeModel: z.string().min(1).max(200).optional(),
  judgePromptId: z.string().uuid().nullable().optional(),
  sampleRate: z.number().min(0.01).max(1).optional(),
  dailyLimit: z.number().int().positive().nullable().optional(),
  alertBelow: z.number().int().min(0).max(100).nullable().optional(),
  filter: EvalRuleFilterSchema.optional(),
});
export type UpdateEvalRuleDto = z.infer<typeof UpdateEvalRuleSchema>;

/** API response shape for one rule, with today's aggregate stats attached. */
export interface EvalRuleResponse {
  id: string;
  name: string;
  enabled: boolean;
  kind: 'llm_judge';
  criteria: string;
  judgeModel: string | null;
  judgePromptId: string | null;
  sampleRate: number;
  dailyLimit: number | null;
  alertBelow: number | null;
  filter: EvalRuleFilter;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  todayCount: number;
  todayMeanScore: number | null;
}

export const RuleScoreListQuerySchema = z.object({
  page: pageParam(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  minScore: z.coerce.number().int().min(0).max(100).optional(),
  maxScore: z.coerce.number().int().min(0).max(100).optional(),
});
export type RuleScoreListQuery = z.infer<typeof RuleScoreListQuerySchema>;

export interface EvalRuleScoreResponse {
  id: string;
  ruleId: string;
  traceId: string;
  spanId: string;
  score: number | null;
  passed: boolean | null;
  reason: string | null;
  judgeTraceId: string | null;
  costUsd: number | null;
  createdAt: string;
}

/**
 * Body for `POST /eval-rules/:id/preview`.
 *
 * `limit` is a spend control, not a formatting hint: every span past the first
 * is one more paid judge completion. It is therefore validated rather than
 * coerced — `Number("abc")` is `NaN`, `Math.min(NaN, 10)` is `NaN`, and
 * `length >= NaN` is false forever, which is how an unvalidated limit turned a
 * ten-call dry run into a two-hundred-call one. A value over the ceiling is
 * refused rather than clamped, so a caller asking for 200 is told the maximum
 * instead of quietly getting 10.
 */
export const PreviewSchema = z.object({
  limit: z.number().int().min(1).max(10).default(10),
});
export type PreviewDto = z.infer<typeof PreviewSchema>;

export const ToDatasetSchema = z.object({
  datasetName: z.string().min(1).max(200),
  threshold: z.number().int().min(0).max(100),
  limit: z.number().int().min(1).max(500).default(100),
});
export type ToDatasetDto = z.infer<typeof ToDatasetSchema>;

/** One dry-run verdict returned by `POST /eval-rules/:id/preview`. Never persisted. */
export interface PreviewVerdict {
  spanId: string;
  traceId: string;
  score: number | null;
  passed: boolean | null;
  reason: string | null;
}

/**
 * Reason prefix of a row the processor writes when the judge call itself failed (an
 * `AppError`: provider error, removed judge model). Such a row is not a score, so it is
 * left out of the daily limit and of today's stats.
 */
export const JUDGE_FAILED_PREFIX = 'judge call failed: ';

/** Reason prefix of a row written for an error the processor did not expect. Not a score either. */
export const SCORING_FAILED_PREFIX = 'scoring failed: ';
