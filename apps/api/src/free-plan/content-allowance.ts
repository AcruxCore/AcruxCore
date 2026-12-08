import { FreePlanLimitError } from '../shared/errors';
import { loadFreePlanConfig } from './free-plan.config';
import { FreePlanRepository } from './free-plan.repository';
import { FreePlanService } from './free-plan.service';

const repo = new FreePlanRepository();
const plan = new FreePlanService(repo);

/** The content kinds with a count-based free-plan limit, and the noun the refusal uses. */
const NOUN = { websitePages: 'pages', documents: 'documents', spreadsheetFiles: 'tables' } as const;

/** A content kind counted against the free plan. */
export type AllowanceKind = keyof typeof NOUN;

/**
 * Where content goes: a base's id, or, for a base not created yet, whether it will embed on the
 * free model.
 */
export type AllowanceTarget = string | { onFreeModel: boolean };

/**
 * Whether a count limit applies to an addition. Pages and documents follow the base's embedding
 * model: limited only while the base embeds on the free model, whatever key the team has (FAQ
 * Q27). Spreadsheets have no embedding model, so they keep the team rule: limited until the team
 * has a working key of its own.
 */
async function limitApplies(teamId: string, kind: AllowanceKind, target: AllowanceTarget): Promise<boolean> {
  if (kind === 'spreadsheetFiles') return plan.isFree(teamId);
  return typeof target === 'string' ? repo.isBaseOnFreeModel(teamId, target) : target.onFreeModel;
}

/**
 * How many more of a kind the team may add to a base.
 *
 * @param teamId - The team.
 * @param kind - `websitePages` (sitemap and pushed pages), `documents` (uploads in documents
 *   bases) or `spreadsheetFiles` (tables).
 * @param target - The base the content goes into (its embedding model decides whether the page
 *   and document limits apply), or `{ onFreeModel }` for a base about to be created.
 * @returns `max(0, limit - used)`, where `used` counts the whole team's pool on the free model;
 *   null when no limit applies: the server provides no free plan, that limit is `unlimited`, the
 *   base embeds on the team's own model, or (spreadsheets) the team has a verified key.
 */
export async function remainingAllowance(teamId: string, kind: AllowanceKind, target: AllowanceTarget): Promise<number | null> {
  const limit = loadFreePlanConfig()?.limits[kind];
  if (limit === null || limit === undefined) return null;
  if (!(await limitApplies(teamId, kind, target))) return null;
  const used = (await repo.countContent(teamId))[kind];
  return Math.max(0, limit - used);
}

/**
 * Refuses an addition that would take a base past a count limit. Counts in a read before the
 * insert, so requests that arrive together can overshoot by one each (as the answer limit does);
 * the tables upload calls it inside its base lock.
 *
 * @param teamId - The team.
 * @param kind - What is being added.
 * @param adding - How many of it.
 * @param knowledgeBaseId - The base it goes into.
 * @throws {FreePlanLimitError} 403 `FREE_PLAN_LIMIT` when `used + adding` passes the limit.
 *   Never throws when no limit applies (see {@link remainingAllowance}).
 */
export async function assertWithinAllowance(teamId: string, kind: AllowanceKind, adding: number, knowledgeBaseId: string): Promise<void> {
  const remaining = await remainingAllowance(teamId, kind, knowledgeBaseId);
  if (remaining === null || adding <= remaining) return;
  const limit = loadFreePlanConfig()!.limits[kind]!; // non-null: remaining was a number
  throw new FreePlanLimitError(limit - remaining, limit, NOUN[kind], kind === 'spreadsheetFiles' ? 'plan' : 'embedding');
}

/**
 * Refuses spreadsheet bytes that would take a free-plan team past its total size limit.
 *
 * @param teamId - The team.
 * @param addingBytes - Size of the tables being added, as CSV.
 * @throws {FreePlanLimitError} 403 `FREE_PLAN_LIMIT`, in MB, when the total would pass the limit.
 */
export async function assertSpreadsheetBytesAllowed(teamId: string, addingBytes: number): Promise<void> {
  const limit = loadFreePlanConfig()?.limits.spreadsheetBytes;
  if (limit === null || limit === undefined || !(await plan.isFree(teamId))) return;
  const used = (await repo.countContent(teamId)).spreadsheetBytes;
  if (used + addingBytes <= limit) return;
  const mb = (n: number) => (n / (1024 * 1024)).toFixed(1);
  throw new FreePlanLimitError(mb(used), mb(limit), 'MB', 'plan');
}

/**
 * The page cap for a PDF added to a base on the free embedding model.
 *
 * @param teamId - The team.
 * @param knowledgeBaseId - The base the PDF goes into.
 * @returns The `FREE_PLAN_PDF_PAGES` limit; undefined when no cap applies (the base embeds on the
 *   team's own model, or the limit is `unlimited`).
 */
export async function freePdfPageCap(teamId: string, knowledgeBaseId: string): Promise<number | undefined> {
  const cap = loadFreePlanConfig()?.limits.pdfPages;
  if (cap === null || cap === undefined) return undefined;
  return (await repo.isBaseOnFreeModel(teamId, knowledgeBaseId)) ? cap : undefined;
}
