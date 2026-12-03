/** A high surrogate not followed by a low one, or a low surrogate not preceded by a high one. */
const LONE_SURROGATE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;

/**
 * Whether Postgres can store `text` in a `text` or `jsonb` column. It refuses two things a
 * JavaScript string may hold: the NUL character, and a lone UTF-16 surrogate (half an
 * emoji). Either one fails the whole write.
 *
 * @param text - Any string.
 * @returns False when `text` holds `\u0000` or a lone surrogate.
 */
export function isStorableText(text: string): boolean {
  return !text.includes('\u0000') && !LONE_SURROGATE.test(text);
}

/**
 * Whether every string inside a JSON-like value (object keys included) is storable, per
 * {@link isStorableText}.
 *
 * @param value - A parsed JSON value: a string, number, boolean, null, array or plain object.
 * @returns False when any string in it, at any depth, is not storable.
 */
export function holdsOnlyStorableText(value: unknown): boolean {
  if (typeof value === 'string') return isStorableText(value);
  if (Array.isArray(value)) return value.every(holdsOnlyStorableText);
  if (value !== null && typeof value === 'object') {
    return Object.entries(value).every(([k, v]) => isStorableText(k) && holdsOnlyStorableText(v));
  }
  return true;
}

/**
 * The first `max` UTF-16 code units of `text`, one fewer when the cut would fall between
 * the two halves of a surrogate pair. `String.prototype.slice` would keep the first half
 * alone, which Postgres then refuses to store.
 *
 * @param text - Any string.
 * @param max - Most code units kept; 0 or more.
 * @returns A prefix of `text` that never ends in a lone high surrogate.
 */
export function sliceWhole(text: string, max: number): string {
  if (text.length <= max) return text;
  const code = text.charCodeAt(max - 1);
  return text.slice(0, code >= 0xd800 && code <= 0xdbff ? max - 1 : max);
}
