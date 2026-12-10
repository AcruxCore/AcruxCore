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

/** Options for {@link holdsOnlyStorableText}. */
export interface StorableTextOptions {
  /**
   * Accept NUL and check only for lone surrogates. For a value the route strips NUL
   * from itself before storing it.
   */
  allowNul?: boolean;
}

/**
 * Whether every string inside a JSON-like value (object keys included) is storable, per
 * {@link isStorableText}.
 *
 * Walks with an explicit stack rather than by recursion: a request body is caller-shaped,
 * and a 10 KB body nested 5,000 levels deep would otherwise overflow the call stack.
 *
 * @param value - A parsed JSON value: a string, number, boolean, null, array or plain object.
 * @param options - `allowNul` to accept NUL; see {@link StorableTextOptions}.
 * @returns False when any string in it, at any depth, is not storable.
 */
export function holdsOnlyStorableText(value: unknown, options: StorableTextOptions = {}): boolean {
  const ok = options.allowNul ? (text: string) => !LONE_SURROGATE.test(text) : isStorableText;
  const pending: unknown[] = [value];
  while (pending.length > 0) {
    const next = pending.pop();
    if (typeof next === 'string') {
      if (!ok(next)) return false;
    } else if (Array.isArray(next)) {
      for (const item of next) pending.push(item);
    } else if (next !== null && typeof next === 'object') {
      for (const [key, child] of Object.entries(next)) {
        if (!ok(key)) return false;
        pending.push(child);
      }
    }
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
