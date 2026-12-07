/**
 * A Live chat list cursor: the last chat's sort time in whole microseconds and its handover id,
 * so the next page is every chat strictly after it in the view's `(time, id)` order.
 *
 * As with the Leads cursor (lead-cursor.ts), it carries values, not a row to look up: a chat
 * taken, returned or ended after the page was read still marks the right place, and a cursor
 * from another team only filters the caller's own rows. Which time it holds depends on the view
 * (`requested_at` or `taken_at`); a cursor from another view only moves the start of the page.
 */
export interface ChatCursor {
  /** Sort time as microseconds since the Unix epoch, a decimal integer string. */
  micros: string;
  id: string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * @param cursor - The position to encode.
 * @returns An opaque, URL-safe string.
 */
export function encodeChatCursor(cursor: ChatCursor): string {
  return Buffer.from(`${cursor.micros}.${cursor.id}`, 'utf8').toString('base64url');
}

/**
 * @param raw - A string from {@link encodeChatCursor}.
 * @returns The position, or null when `raw` is not a cursor this API issued. At most 16 digits
 *   (past the year 2286), so the time stays inside what Postgres can add to the epoch.
 */
export function decodeChatCursor(raw: string): ChatCursor | null {
  const [micros, id, extra] = Buffer.from(raw, 'base64url').toString('utf8').split('.');
  if (extra !== undefined || !micros || !id || !/^\d{1,16}$/.test(micros) || !UUID.test(id)) return null;
  return { micros, id: id.toLowerCase() };
}
