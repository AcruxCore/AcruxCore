/**
 * Words DuckDB will not take as an unquoted table name: its `reserved` keywords plus its
 * `type_function` ones (`join`, `left`, `semi`, `asof` …), which break `FROM <name> WHERE` or
 * a join just as badly. Baked from DuckDB 2.0.1's `duckdb_keywords()` where
 * `keyword_category IN ('reserved', 'type_function')`; `table-name.test.ts` compares it with
 * the live function, so a DuckDB upgrade that changes the set fails that test.
 */
export const RESERVED_TABLE_NAMES: ReadonlySet<string> = new Set([
  'all', 'analyse', 'analyze', 'and', 'anti', 'any', 'array', 'as', 'asc', 'asof', 'asymmetric',
  'at', 'authorization', 'binary', 'both', 'by', 'case', 'cast', 'check', 'collate', 'collation',
  'column', 'columns', 'concurrently', 'constraint', 'create', 'cross', 'default', 'deferrable',
  'desc', 'describe', 'distinct', 'do', 'else', 'end', 'except', 'false', 'fetch', 'for',
  'foreign', 'freeze', 'from', 'full', 'generated', 'glob', 'group', 'having', 'ilike', 'in',
  'initially', 'inner', 'intersect', 'into', 'is', 'isnull', 'join', 'lambda', 'lateral',
  'leading', 'left', 'like', 'limit', 'map', 'natural', 'not', 'notnull', 'null', 'offset', 'on',
  'only', 'or', 'order', 'outer', 'overlaps', 'pivot', 'pivot_longer', 'pivot_wider', 'placing',
  'positional', 'primary', 'qualify', 'references', 'returning', 'right', 'select', 'semi', 'show',
  'similar', 'some', 'struct', 'summarize', 'symmetric', 'table', 'tablesample', 'then', 'to',
  'trailing', 'true', 'try_cast', 'tuple', 'union', 'unique', 'unpack', 'unpivot', 'using',
  'variadic', 'verbose', 'when', 'where', 'window', 'with',
]);
