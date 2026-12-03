/**
 * Drops what follows the last piece of real SQL in one statement: trailing whitespace,
 * `-- line` and `/* block *\/` comments, and the terminating `;` (or several), so the
 * statement can be wrapped as a subquery (`SELECT … FROM (\n<sql>\n)`).
 *
 * A small lexer tells code from text: it skips `'…'` strings (`''` escapes), `E'…'` strings
 * (backslash escapes), `"…"` identifiers, `$tag$…$tag$` strings and nested block comments, so
 * a `;` or `--` inside any of them is kept. An unterminated block comment leaves the text
 * as it is (trimmed), so DuckDB's parser reports it instead of this function hiding it. If
 * it ever misreads the text, the caller's parser check of the result still decides what runs.
 *
 * @param sql - One SQL statement as written, possibly with a terminator and comments after it.
 * @returns The statement up to its last code character, with no trailing `;`.
 */
export function stripStatementEnd(sql: string): string {
  const { mask: isCode, openComment } = codeMask(sql);
  if (openComment) return sql.trim();
  let end = sql.length;
  while (end > 0) {
    const i = end - 1;
    if (!isCode[i] || /\s/.test(sql[i]) || sql[i] === ';') end = i;
    else break;
  }
  return sql.slice(0, end).trim();
}

/** A dollar-quote opener at a given position: `$$` or `$tag$` (a tag may hold digits, not lead with one). */
const DOLLAR_TAG = /\$(?:[A-Za-z_][A-Za-z0-9_]*)?\$/y;

/**
 * Marks each character of `sql` as code (true) or as part of a comment (false), and says
 * whether a block comment was left open at the end.
 */
function codeMask(sql: string): { mask: boolean[]; openComment: boolean } {
  const mask = new Array<boolean>(sql.length).fill(true);
  let i = 0;
  let openComment = false;
  const markComment = (from: number, to: number): void => {
    for (let k = from; k < to; k++) mask[k] = false;
  };

  while (i < sql.length) {
    const ch = sql[i];
    const next = sql[i + 1];
    if (ch === '-' && next === '-') {
      const stop = sql.indexOf('\n', i);
      const to = stop === -1 ? sql.length : stop;
      markComment(i, to);
      i = to;
    } else if (ch === '/' && next === '*') {
      let depth = 1;
      let k = i + 2;
      while (k < sql.length && depth > 0) {
        if (sql[k] === '/' && sql[k + 1] === '*') {
          depth++;
          k += 2;
        } else if (sql[k] === '*' && sql[k + 1] === '/') {
          depth--;
          k += 2;
        } else {
          k++;
        }
      }
      if (depth > 0) openComment = true;
      markComment(i, k);
      i = k;
    } else if ((ch === 'e' || ch === 'E') && next === "'" && !/[A-Za-z0-9_]/.test(sql[i - 1] ?? '')) {
      i = skipQuoted(sql, i + 1, "'", true);
    } else if (ch === "'" || ch === '"') {
      i = skipQuoted(sql, i, ch, false);
    } else if (ch === '$') {
      DOLLAR_TAG.lastIndex = i;
      const tag = DOLLAR_TAG.exec(sql)?.[0];
      if (tag) {
        const close = sql.indexOf(tag, i + tag.length);
        i = close === -1 ? sql.length : close + tag.length;
      } else {
        i++;
      }
    } else {
      i++;
    }
  }
  return { mask, openComment };
}

/** Returns the index just past the quoted text that opens at `start` with `quote`. */
function skipQuoted(sql: string, start: number, quote: string, backslashEscapes: boolean): number {
  let k = start + 1;
  while (k < sql.length) {
    if (backslashEscapes && sql[k] === '\\') {
      k += 2;
    } else if (sql[k] === quote) {
      if (sql[k + 1] === quote) k += 2;
      else return k + 1;
    } else {
      k++;
    }
  }
  return sql.length;
}
