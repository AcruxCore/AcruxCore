import { tokenizer } from './tokenizer';

/**
 * Most tokens one character can span. A character is at most four UTF-8 bytes and every
 * `cl100k_base` token holds at least one, so a cut never needs to move further than this.
 */
const MAX_TOKENS_PER_CHAR = 4;

/**
 * Whether cutting `tokens` before index `at` keeps every character whole. A token can hold part
 * of a multi-byte character (CJK, emoji, accented letters), and a piece decoded on its own then
 * shows U+FFFD where the split character was. The check decodes only the few tokens on either
 * side of the cut.
 *
 * @param tokens - `cl100k_base` tokens of one text.
 * @param at - A cut position, 0 to `tokens.length`.
 * @returns True at either end, or when the tokens before and after decode to the same text apart
 *   as together.
 */
function isCharBoundary(tokens: number[], at: number): boolean {
  if (at <= 0 || at >= tokens.length) return true;
  const dec = tokenizer().decode;
  const before = tokens.slice(Math.max(0, at - MAX_TOKENS_PER_CHAR), at);
  const after = tokens.slice(at, at + MAX_TOKENS_PER_CHAR);
  return dec(before) + dec(after) === dec(before.concat(after));
}

/**
 * Moves a cut to the nearest position that splits no character, searching from `at` toward
 * `toward` first, then the other way when that side has none (only possible when the room
 * between them is smaller than one character's tokens).
 *
 * @param tokens - `cl100k_base` tokens of one text.
 * @param at - The wanted cut, 0 to `tokens.length`.
 * @param toward - The furthest the cut may move in the preferred direction (inclusive); a chunk's
 *   end passes its start, an overlap's start passes the chunk's end.
 * @returns A cut that keeps every character whole, or `at` when none is within reach.
 */
export function alignCut(tokens: number[], at: number, toward: number): number {
  const step = toward < at ? -1 : 1;
  for (let i = 0; i <= MAX_TOKENS_PER_CHAR && (step < 0 ? at + i * step >= toward : at + i * step <= toward); i++) {
    if (isCharBoundary(tokens, at + i * step)) return at + i * step;
  }
  for (let i = 1; i <= MAX_TOKENS_PER_CHAR; i++) {
    const cut = at - i * step;
    if (cut < 0 || cut > tokens.length) break;
    if (isCharBoundary(tokens, cut)) return cut;
  }
  return at;
}

/**
 * Cuts tokens into consecutive windows of at most `size` tokens, each ending where no character
 * is split, so every window decodes on its own to exactly its part of the text.
 *
 * @param tokens - `cl100k_base` tokens of one text.
 * @param size - Most tokens per window, > 0. A window holds more only when one character needs
 *   more tokens than `size`.
 * @returns The windows, in order; joined, they are `tokens`.
 */
export function tokenWindows(tokens: number[], size: number): number[][] {
  const out: number[][] = [];
  for (let start = 0; start < tokens.length; ) {
    const end = alignCut(tokens, Math.min(start + size, tokens.length), start + 1);
    out.push(tokens.slice(start, end));
    start = end;
  }
  return out;
}
