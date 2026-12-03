import { DuckDBDecimalType, DuckDBTypeId, type DuckDBResultReader, type DuckDBType } from '@duckdb/node-api';

/** Longest text a result cell keeps; the rest is cut inside DuckDB, before it is read. */
export const MAX_CELL_TEXT = 500;

/** A DECIMAL this wide or narrower converts to a JS number without losing a digit. */
const MAX_EXACT_DECIMAL_WIDTH = 15;

/** Integer types DuckDB's JSON reader hands back as strings. */
const BIG_INTEGER_TYPES: ReadonlySet<DuckDBTypeId> = new Set([
  DuckDBTypeId.BIGINT,
  DuckDBTypeId.UBIGINT,
  DuckDBTypeId.HUGEINT,
  DuckDBTypeId.UHUGEINT,
]);

/** Timestamp types, which the JS reader turns into `Date`s. */
const TIMESTAMP_TYPES: ReadonlySet<DuckDBTypeId> = new Set([
  DuckDBTypeId.TIMESTAMP,
  DuckDBTypeId.TIMESTAMP_S,
  DuckDBTypeId.TIMESTAMP_MS,
  DuckDBTypeId.TIMESTAMP_NS,
  DuckDBTypeId.TIMESTAMP_TZ,
  DuckDBTypeId.TIMESTAMP_TZ_NS,
]);

/** Fixed-size types whose values are small, so they are read as they are. */
const SMALL_SCALAR_TYPES: ReadonlySet<DuckDBTypeId> = new Set([
  ...BIG_INTEGER_TYPES,
  ...TIMESTAMP_TYPES,
  DuckDBTypeId.BOOLEAN,
  DuckDBTypeId.TINYINT,
  DuckDBTypeId.SMALLINT,
  DuckDBTypeId.INTEGER,
  DuckDBTypeId.UTINYINT,
  DuckDBTypeId.USMALLINT,
  DuckDBTypeId.UINTEGER,
  DuckDBTypeId.FLOAT,
  DuckDBTypeId.DOUBLE,
  DuckDBTypeId.DECIMAL,
  DuckDBTypeId.DATE,
  DuckDBTypeId.TIME,
  DuckDBTypeId.TIME_NS,
  DuckDBTypeId.TIME_TZ,
  DuckDBTypeId.INTERVAL,
  DuckDBTypeId.UUID,
  DuckDBTypeId.SQLNULL,
]);

/** Nested types, read as their JSON text. */
const NESTED_TYPES: ReadonlySet<DuckDBTypeId> = new Set([
  DuckDBTypeId.LIST,
  DuckDBTypeId.STRUCT,
  DuckDBTypeId.MAP,
  DuckDBTypeId.ARRAY,
  DuckDBTypeId.UNION,
]);

/** The select list that reads a result with every cell's size capped, and how to decode it. */
export type CappedSelect = {
  /** Select list over a subquery whose columns are aliased `c0`, `c1`, …. */
  list: string;
  /** Positions of nested columns, which arrive as (cut) JSON text. */
  nested: ReadonlySet<number>;
};

/**
 * Builds the select list that caps every cell inside DuckDB, so an oversized value never
 * reaches JS or the IPC channel: text is `left(…, 500)`, a list/struct/map is its JSON text
 * cut at 501 characters (one over, to tell a cut value from a whole one), and any other
 * variable-size type (BLOB, BIT, BIGNUM, ENUM …) is cast to text and cut. Small fixed-size
 * values pass through.
 *
 * @param names - The result's column names, in order (they may repeat).
 * @param types - The result's column types, in order.
 * @returns The select list (over columns aliased `c0`, `c1`, …) and the nested positions.
 */
export function cappedSelect(names: string[], types: DuckDBType[]): CappedSelect {
  const nested = new Set<number>();
  const list = types.map((type, i) => {
    const col = `c${i}`;
    const as = ` AS "${names[i].replace(/"/g, '""')}"`;
    if (SMALL_SCALAR_TYPES.has(type.typeId)) return `${col}${as}`;
    if (NESTED_TYPES.has(type.typeId)) {
      nested.add(i);
      return `left(to_json(${col})::VARCHAR, ${MAX_CELL_TEXT + 1})${as}`;
    }
    return `left(${col}::VARCHAR, ${MAX_CELL_TEXT})${as}`;
  });
  return { list: list.join(', '), nested };
}

/**
 * Reads a capped result's rows as JSON-safe values: BIGINT/HUGEINT become numbers when they
 * fit a safe integer and strings otherwise, a DECIMAL becomes a number when at most 15 digits
 * wide and a string otherwise, timestamps become ISO strings, dates stay `YYYY-MM-DD`, and a
 * nested value becomes its JSON value when whole (numbers inside it follow the same exactness
 * rule) or its JSON text cut at 500 when not.
 *
 * @param reader - A fully read result of a {@link cappedSelect} query.
 * @param nested - The nested positions from {@link cappedSelect}.
 * @returns The rows, each an array in column order.
 */
export function jsonSafeRows(reader: DuckDBResultReader, nested: ReadonlySet<number>): unknown[][] {
  const types = reader.columnTypes();
  const jsonRows = reader.getRowsJson();
  let jsRows: unknown[][] = [];
  if (types.some((t) => TIMESTAMP_TYPES.has(t.typeId))) {
    try {
      jsRows = reader.getRowsJS();
    } catch {
      // The JS reader throws on a value it cannot represent (a timestamp past JS Date's
      // range). DuckDB's own text for the cell is still a correct answer, so the timestamps
      // keep that form instead of failing the query.
      jsRows = [];
    }
  }
  return jsonRows.map((row, r) =>
    row.map((value, c) => (nested.has(c) ? nestedValue(value) : cellValue(value, types[c], jsRows[r]?.[c]))),
  );
}

/** Decodes a nested cell's JSON text, or keeps it cut when DuckDB cut it. */
function nestedValue(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  if (value.length > MAX_CELL_TEXT) return value.slice(0, MAX_CELL_TEXT);
  try {
    return JSON.parse(value, exactNumber) as unknown;
  } catch {
    // Not every nested value has a JSON form DuckDB writes back as valid JSON (NaN inside a
    // list, for one); its text is still the honest answer.
    return value;
  }
}

/**
 * JSON.parse reviver that keeps a number only when JS holds it exactly, by the same rule as a
 * scalar cell: an integer must be a safe integer, any other number must have at most 15
 * significant digits or print back as the same text (as a double's shortest form does).
 * Otherwise the literal's own text is kept, so `9007199254740993` inside a list stays exact.
 * Uses the reviver's `context.source` (Node 22+).
 */
function exactNumber(_key: string, value: unknown, context?: { source?: string }): unknown {
  const source = context?.source;
  if (typeof value !== 'number' || source === undefined) return value;
  if (/^-?\d+$/.test(source)) return Number.isSafeInteger(value) ? value : source;
  if (significantDigits(source) <= MAX_EXACT_DECIMAL_WIDTH || String(value) === source) return value;
  return source;
}

/** Counts the significant digits of a JSON number literal (`-0.00120e5` → 2). */
function significantDigits(literal: string): number {
  const mantissa = literal.split(/[eE]/)[0].replace(/[-+.]/g, '');
  return mantissa.replace(/^0+/, '').replace(/0+$/, '').length;
}

/** Converts one scalar cell; `js` is the JS reader's value, present only for timestamp results. */
function cellValue(value: unknown, type: DuckDBType, js: unknown): unknown {
  if (value === null) return null;
  if (BIG_INTEGER_TYPES.has(type.typeId)) {
    const n = Number(value);
    return Number.isSafeInteger(n) ? n : String(value);
  }
  if (type instanceof DuckDBDecimalType) {
    return type.width <= MAX_EXACT_DECIMAL_WIDTH ? Number(value) : String(value);
  }
  if (TIMESTAMP_TYPES.has(type.typeId) && js instanceof Date && !Number.isNaN(js.getTime())) {
    return js.toISOString();
  }
  return value;
}
