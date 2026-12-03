/**
 * Paragraph and sentence splits for the chunkers, in one linear pass.
 *
 * They return exactly what `text.split(/(?<=\n\s*\n)/)` and `text.split(/(?<=[.!?]\s+)/)`
 * return. Those lookbehinds re-scan the whole preceding whitespace run at every position, so a
 * long run (a paste of `"\n \n "` repeated, or a full stop followed by 50,000 spaces) took
 * seconds to hours in the shared worker.
 */

/** Same set of characters as the regex class `\s`. */
const WHITESPACE = /\s/;

/** Cuts `text` after each index in `cuts` (increasing, each strictly inside the text). */
function cutAfter(text: string, cuts: number[]): string[] {
  const out: string[] = [];
  let from = 0;
  for (const end of cuts) {
    out.push(text.slice(from, end));
    from = end;
  }
  out.push(text.slice(from));
  return out;
}

/**
 * Splits text after every paragraph break: after a newline that has another newline earlier
 * in the same whitespace run. Each piece keeps its trailing whitespace, so joining the pieces
 * gives back the text.
 *
 * @param text - Any text.
 * @returns The pieces, in order; `['']` for the empty string.
 */
export function splitParagraphs(text: string): string[] {
  const cuts: number[] = [];
  let newlinesInRun = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (!WHITESPACE.test(ch)) {
      newlinesInRun = 0;
      continue;
    }
    if (ch !== '\n') continue;
    // A cut at the very end of the text would make an empty last piece; split() makes none.
    if (newlinesInRun > 0 && i + 1 < text.length) cuts.push(i + 1);
    newlinesInRun++;
  }
  return cutAfter(text, cuts);
}

/**
 * Splits text after every whitespace character of a run that directly follows `.`, `!` or
 * `?`. A sentence end followed by three spaces therefore cuts three times, as the lookbehind
 * did. Joining the pieces gives back the text.
 *
 * @param text - Any text.
 * @returns The pieces, in order; `['']` for the empty string.
 */
export function splitSentences(text: string): string[] {
  const cuts: number[] = [];
  let runFollowsSentenceEnd = false;
  let previous = '';
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (!WHITESPACE.test(ch)) {
      runFollowsSentenceEnd = false;
      previous = ch;
      continue;
    }
    if (!WHITESPACE.test(previous)) runFollowsSentenceEnd = previous === '.' || previous === '!' || previous === '?';
    if (runFollowsSentenceEnd && i + 1 < text.length) cuts.push(i + 1);
    previous = ch;
  }
  return cutAfter(text, cuts);
}
