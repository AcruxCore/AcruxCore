/** An ATX heading's opening: up to three spaces, one to six `#`, then at least one space or tab. */
const OPENING = /^ {0,3}(#{1,6})[ \t]+/;

/** Characters the old pattern's `.` could not match; a line holding one was not a heading. */
const NOT_DOT = /[\n\r\u2028\u2029]/;

/** A parsed heading line. */
export interface HeadingLine {
  /** 1 to 6, the number of `#`. */
  level: number;
  /** The title, trimmed, without the optional closing `#` sequence. */
  title: string;
}

/** Whether `ch` is a space or a tab. */
function isBlank(ch: string | undefined): boolean {
  return ch === ' ' || ch === '\t';
}

/**
 * Reads one line as a Markdown ATX heading (`## Returns`, `## Returns ##`).
 *
 * Gives the same result as `/^ {0,3}(#{1,6})[ \t]+(.*?)(?:[ \t]+#+)?[ \t]*$/` followed by
 * trimming the title, but in one linear pass. That pattern backtracked over nested blank runs:
 * a `#`, 4,000 spaces and a lone CR took 24 s in the shared worker, and the cost grew with the
 * cube of the run.
 *
 * @param line - One line, without its line break.
 * @returns The level and title, or `null` when the line is not a heading.
 */
export function parseHeadingLine(line: string): HeadingLine | null {
  const opening = OPENING.exec(line);
  if (!opening) return null;
  const rest = line.slice(opening[0].length);
  if (NOT_DOT.test(rest)) return null;

  let end = rest.length;
  while (end > 0 && isBlank(rest[end - 1])) end--;
  // A closing sequence is `#`s at the end, after a space or tab inside the title. When the
  // whole title is `#`s, the old pattern kept them as the title: its lazy title reached the
  // end of the line before it ever gave blanks back from the opening.
  let hashes = end;
  while (hashes > 0 && rest[hashes - 1] === '#') hashes--;
  if (hashes < end && hashes > 0 && isBlank(rest[hashes - 1])) end = hashes;
  return { level: opening[1]!.length, title: rest.slice(0, end).trim() };
}
