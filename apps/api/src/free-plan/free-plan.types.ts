import { z } from 'zod';

/**
 * One free-plan limit: a whole number (`0` means none allowed), or `null` when the server's
 * `.env` set it to `unlimited`.
 */
export type Limit = number | null;

/** The free plan's limits, as the server's `.env` sets them (see `free-plan.config.ts`). */
export interface FreePlanLimits {
  /** Agent runs on the provided chat model per team per UTC calendar month. */
  answersPerMonth: Limit;
  /** Website pages (sitemap and pushed pages) per team, all bases together. */
  websitePages: Limit;
  /** Uploaded documents per team, in documents bases. */
  documents: Limit;
  /** Pages per uploaded PDF. */
  pdfPages: Limit;
  /** Spreadsheet tables per team: one per CSV file or XLSX sheet. */
  spreadsheetFiles: Limit;
  /** Spreadsheet bytes per team (`FREE_PLAN_SPREADSHEET_MB` × 1 MiB). */
  spreadsheetBytes: Limit;
}

/**
 * The free plan as this server runs it. Exists only while `PLATFORM_OPENROUTER_API_KEY` is
 * set; {@link FreePlanConfig.apiKey} is that key and never leaves the API.
 */
export interface FreePlanConfig {
  /** The platform OpenRouter key every managed call is made with. */
  apiKey: string;
  /** OpenRouter model id the managed chat model calls. */
  chatModel: string;
  /** OpenRouter model id the managed embedding model calls. */
  embeddingModel: string;
  /** Where the platform key is sent (OpenRouter's API, or a fake provider in tests). */
  baseUrl: string;
  /** Every limit, read from `.env`. */
  limits: FreePlanLimits;
}

/**
 * Which plan a team is on.
 * - `none`: this server provides no free models (`PLATFORM_OPENROUTER_API_KEY` is unset).
 * - `free`: free models are provided and the team has no verified connection of its own.
 * - `own_key`: the team has a verified connection of its own; content limits and locks are off.
 */
export type PlanKind = 'none' | 'free' | 'own_key';

/** What the team has used so far, counted from its real rows. */
export interface PlanUsage {
  /** Agent runs on the provided chat model since the start of this UTC month. */
  answersThisMonth: number;
  /** Website pages (sitemap and pushed pages) in the team's active bases. */
  websitePages: number;
  /** Uploaded documents in the team's active documents bases. */
  documents: number;
  /** Tables in the team's active tables bases (one per CSV file or XLSX sheet). */
  spreadsheetFiles: number;
  /** Total size of those tables' source files, in bytes. */
  spreadsheetBytes: number;
}

/**
 * The limits every team has, whatever its plan: they come from the knowledge code's own
 * constants, so the dashboard shows them without hard-coding a number.
 */
export interface BaseLimits {
  /** Pages one website (sitemap) reads at most. */
  sitemapPages: number;
  /** Files in one upload request. */
  filesPerUpload: number;
  /** Bytes per uploaded document. */
  fileBytes: number;
  /** Pages per PDF. */
  pdfPages: number;
  /** Tables (CSV files or XLSX sheets) per spreadsheet base. */
  tableFiles: number;
  /** Total source bytes per spreadsheet base. */
  tablesBytes: number;
}

/** Response of `GET /api/v1/plan`: the team's plan, the live limits and current usage. */
export interface PlanStatus {
  plan: PlanKind;
  /** The server's limits; null when the server provides no free models (`plan: 'none'`). */
  limits: FreePlanLimits | null;
  usage: PlanUsage;
  /** The team's own verified connection, the one that lifts the limits; null when there is none. */
  ownConnection: { id: string; provider: string; label: string } | null;
  /**
   * Active agents that run on the provided chat model, set on the agent or, when the agent has
   * no model, on its prompt version. Their answers count against the monthly limit on every plan.
   */
  agentsOnFreeModel: number;
  /** The limits every team has, on every plan. */
  baseLimits: BaseLimits;
}

/**
 * Body of `POST /api/v1/plan/move-assistants`: the team's own verified connection, and the
 * provider's model id the new chat model calls.
 */
export const MoveAssistantsSchema = z.object({
  connectionId: z.string().uuid('connectionId must be a UUID.'),
  upstreamModel: z.string().trim().min(1, 'Pick a model.').max(200),
});

/** Validated body of `POST /api/v1/plan/move-assistants`. */
export type MoveAssistantsDto = z.infer<typeof MoveAssistantsSchema>;

/** Response of `POST /api/v1/plan/move-assistants`. */
export interface MoveAssistantsResult {
  /** The chat model created on the team's own key. */
  model: { id: string; publicName: string; upstreamModel: string };
  /** The agents now on that model, oldest first. */
  movedAgentIds: string[];
}
