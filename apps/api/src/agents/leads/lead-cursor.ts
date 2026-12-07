/**
 * A Leads page cursor: the last lead's `created_at` in whole microseconds and its id, so the
 * next page is every lead strictly older in `(created_at, id)` order.
 *
 * The cursor carries values, not a lead to look up. A lead that changed status or was
 * deleted after the page was read still marks the right place, and a cursor from another
 * agent or team only filters the caller's own rows. Microseconds, because `created_at` is
 * stored to the microsecond and a millisecond `Date` would skip leads saved in the same
 * millisecond.
 */
export interface LeadCursor {
  /** `created_at` as microseconds since the Unix epoch, a decimal integer string. */
  micros: string;
  id: string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * @param cursor - The position to encode.
 * @returns An opaque, URL-safe string.
 */
export function encodeLeadCursor(cursor: LeadCursor): string {
  return Buffer.from(`${cursor.micros}.${cursor.id}`, 'utf8').toString('base64url');
}

/**
 * @param raw - A string from {@link encodeLeadCursor}.
 * @returns The position, or null when `raw` is not a cursor this API issued. At most 16 digits
 *   (past the year 2286), so the time stays inside what Postgres can add to the epoch.
 */
export function decodeLeadCursor(raw: string): LeadCursor | null {
  const [micros, id, extra] = Buffer.from(raw, 'base64url').toString('utf8').split('.');
  if (extra !== undefined || !micros || !id || !/^\d{1,16}$/.test(micros) || !UUID.test(id)) return null;
  return { micros, id: id.toLowerCase() };
}
