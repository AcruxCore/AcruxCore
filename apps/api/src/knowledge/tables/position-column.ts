/**
 * Picks the name of the hidden column that numbers a table's rows in file order. DuckDB
 * column names are case-insensitive, so the name differs from every column in any case.
 * The row editor and the rows view both number rows this way (`row_number() OVER () - 1`
 * over the stored CSV), so a row number shown on a page is the row an edit changes.
 *
 * @param columnNames - The table's column names.
 * @returns `__acx_pos`, with underscores added until no column has that name.
 */
export function positionColumnName(columnNames: string[]): string {
  const lowerNames = new Set(columnNames.map((n) => n.toLowerCase()));
  let pos = '__acx_pos';
  while (lowerNames.has(pos.toLowerCase())) pos += '_';
  return pos;
}
