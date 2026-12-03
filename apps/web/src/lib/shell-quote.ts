/**
 * Wraps a string in POSIX single quotes so a shell reads it back as exactly that string.
 *
 * Inside single quotes the shell expands nothing (`$`, backticks, `\` are literal), so the only
 * character that needs handling is `'` itself: it closes the quote, adds an escaped quote and
 * reopens (`'\''`). Used for copy-and-run snippets that embed values the user did not type, such
 * as a URL taken from a crawled sitemap, where an unquoted `'$(…)'` would run in the user's shell.
 *
 * @param value - Any string, including an empty one or one with newlines.
 * @returns The quoted word, safe to paste as one shell argument.
 */
export function shellSingleQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}
