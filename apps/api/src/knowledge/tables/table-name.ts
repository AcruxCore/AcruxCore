import { RESERVED_TABLE_NAMES } from './reserved-table-names';

/** Added to a name DuckDB would read as a keyword. */
const KEYWORD_SUFFIX = '_tbl';

/** Longest table name a tables base allows, suffix included. */
export const MAX_TABLE_NAME_LENGTH = 48;

/** Used when a filename has no letter or digit left once cleaned. Not an SQL keyword. */
const FALLBACK_NAME = 'data';

/**
 * Names a table after its uploaded file: lower snake case, unique within the base.
 *
 * Accents are folded to plain letters (`été` → `ete`), every other run of non
 * `[a-z0-9]` characters becomes one `_`, and a name that would start with a digit gets a
 * `t_` prefix and a DuckDB keyword (`order`, `join`, `semi` …, see
 * {@link RESERVED_TABLE_NAMES}) gets a `_tbl` suffix, so the model can always write the name
 * unquoted. A clash gets `_2`, `_3`, … with the base shortened so the whole name stays within
 * {@link MAX_TABLE_NAME_LENGTH}.
 *
 * @param filename - The uploaded file's name; its last extension is dropped.
 * @param taken - Table names already used in the base (lower case).
 * @returns A name matching `^[a-z_][a-z0-9_]{0,47}$` that is not in `taken`.
 */
export function tableNameFromFilename(filename: string, taken: ReadonlySet<string>): string {
  const stem = filename.replace(/\.[^.]*$/, '');
  let base = stem
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  if (base === '') base = FALLBACK_NAME;
  if (/^[0-9]/.test(base)) base = `t_${base}`;
  base = trimTo(base, MAX_TABLE_NAME_LENGTH);
  if (RESERVED_TABLE_NAMES.has(base)) base = `${base}${KEYWORD_SUFFIX}`;

  if (!taken.has(base)) return base;
  for (let n = 2; ; n++) {
    const suffix = `_${n}`;
    const candidate = `${trimTo(base, MAX_TABLE_NAME_LENGTH - suffix.length)}${suffix}`;
    if (!taken.has(candidate)) return candidate;
  }
}

/** Cuts `name` to `max` characters without leaving a trailing underscore. */
function trimTo(name: string, max: number): string {
  return name.slice(0, max).replace(/_+$/, '') || FALLBACK_NAME;
}
