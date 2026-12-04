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
 * How many more of a kind the team may add.
 *
 * @param teamId - The team.
 * @param kind - `websitePages` (sitemap and pushed pages), `documents` (uploads in documents
 *   bases) or `spreadsheetFiles` (tables).
 * @returns `max(0, limit - used)`; null when no limit applies: the server provides no free
 *   plan, the team has a verified key of its own, or that limit is `unlimited`.
 */
export async function remainingAllowance(teamId: string, kind: AllowanceKind): Promise<number | null> {
  const limit = loadFreePlanConfig()?.limits[kind];
  if (limit === null || limit === undefined) return null;
  if (!(await plan.isFree(teamId))) return null;
  const used = (await repo.countContent(teamId))[kind];
  return Math.max(0, limit - used);
}

/**
 * Refuses an addition that would take a free-plan team past a count limit. Counts in a read
 * before the insert, so requests that arrive together can overshoot by one each (as the
 * answer limit does); the tables upload calls it inside its base lock.
 *
 * @param teamId - The team.
 * @param kind - What is being added.
 * @param adding - How many of it.
 * @throws {FreePlanLimitError} 403 `FREE_PLAN_LIMIT` when `used + adding` passes the limit.
 *   Never throws when no limit applies (see {@link remainingAllowance}).
 */
export async function assertWithinAllowance(teamId: string, kind: AllowanceKind, adding: number): Promise<void> {
  const remaining = await remainingAllowance(teamId, kind);
  if (remaining === null || adding <= remaining) return;
  const limit = loadFreePlanConfig()!.limits[kind]!; // non-null: remaining was a number
  throw new FreePlanLimitError(limit - remaining, limit, NOUN[kind]);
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
  throw new FreePlanLimitError(mb(used), mb(limit), 'MB');
}

/**
 * The page cap for a PDF a free-plan team uploads.
 *
 * @param teamId - The team.
 * @returns The `FREE_PLAN_PDF_PAGES` limit; undefined when no cap applies (not free, or `unlimited`).
 */
export async function freePdfPageCap(teamId: string): Promise<number | undefined> {
  const cap = loadFreePlanConfig()?.limits.pdfPages;
  if (cap === null || cap === undefined) return undefined;
  return (await plan.isFree(teamId)) ? cap : undefined;
}
