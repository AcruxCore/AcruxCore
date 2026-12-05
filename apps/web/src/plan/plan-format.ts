import type { PlanLimit } from '@/api';

const MIB = 1024 * 1024;

/**
 * A whole number with thousands separators, the same on every machine: `1,000`.
 *
 * @param n - The number.
 */
export function formatCount(n: number): string {
  return n.toLocaleString('en-US');
}

/**
 * Bytes as megabytes, the unit the free plan's `.env` uses: `5 MB`, `2.5 MB`.
 *
 * @param bytes - A size in bytes, 0 or more.
 * @returns At most one decimal; a size above 0 but under 0.1 MB reads `under 0.1 MB`, so a small
 *   file never shows as `0 MB`.
 */
export function formatMb(bytes: number): string {
  if (bytes > 0 && bytes < 0.1 * MIB) return 'under 0.1 MB';
  const mb = Math.round((bytes / MIB) * 10) / 10;
  return `${formatCount(mb)} MB`;
}

/**
 * Usage against a free-plan limit, as the usage card and the Plan and limits section show it.
 *
 * @param used - What the team uses now.
 * @param limit - The server's limit; null when it is set to `unlimited`.
 * @param format - How to print a value; counts by default.
 * @returns `12 / 100`, or `12 · No limit` when the limit is off.
 */
export function usageText(used: number, limit: PlanLimit, format: (n: number) => string = formatCount): string {
  return limit === null ? `${format(used)} · No limit` : `${format(used)} / ${format(limit)}`;
}

/**
 * The path every "Unlock with your own key" button opens: the Credentials page, which holds the
 * free plan's how-to and the step that moves assistants to the team's own model.
 */
export const UNLOCK_PATH = '/gateway/connections';
