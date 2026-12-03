/**
 * Removes NUL characters from document text. Postgres `text` cannot store U+0000, so one NUL
 * byte (a mis-named binary file, a UTF-16 text file, some PDF text layers) failed the insert with
 * a 500, and since a batch is stored in one transaction, every other file of the upload with it.
 * A NUL carries no meaning for search, so it is dropped rather than refused.
 *
 * @param text - Any document text: extracted from a file, pasted, pushed or edited.
 * @returns `text` without `\u0000`; the same string when it has none.
 */
export function stripNul(text: string): string {
  return text.includes('\u0000') ? text.replace(/\u0000/g, '') : text;
}
