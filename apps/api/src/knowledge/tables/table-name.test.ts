import { DuckDBInstance } from '@duckdb/node-api';
import { tableNameFromFilename } from './table-name';
import { RESERVED_TABLE_NAMES } from './reserved-table-names';

describe('tableNameFromFilename', () => {
  it('turns a filename into a lower snake case table name', () => {
    expect(tableNameFromFilename('Sales Q3 (final).csv', new Set())).toBe('sales_q3_final');
    expect(tableNameFromFilename('Ventes été.csv', new Set())).toBe('ventes_ete');
  });

  it('adds _2, _3 … when the name is taken', () => {
    expect(tableNameFromFilename('orders.csv', new Set(['orders']))).toBe('orders_2');
    expect(tableNameFromFilename('Orders.CSV', new Set(['orders', 'orders_2']))).toBe('orders_3');
  });

  it('cuts a long name to 48 characters, suffix included', () => {
    const long = `${'a'.repeat(60)}.csv`;
    const first = tableNameFromFilename(long, new Set());
    expect(first).toBe('a'.repeat(48));
    const second = tableNameFromFilename(long, new Set([first]));
    expect(second).toBe(`${'a'.repeat(46)}_2`);
    expect(second.length).toBe(48);
  });

  it('prefixes t_ when the name would start with a digit', () => {
    expect(tableNameFromFilename('2024 sales.csv', new Set())).toBe('t_2024_sales');
  });

  it('falls back to "data" when nothing usable is left', () => {
    expect(tableNameFromFilename('???.csv', new Set())).toBe('data');
    expect(tableNameFromFilename('.csv', new Set(['data']))).toBe('data_2');
  });

  it('adds _tbl to a name DuckDB would read as a keyword', () => {
    expect(tableNameFromFilename('order.csv', new Set())).toBe('order_tbl');
    expect(tableNameFromFilename('Semi.csv', new Set())).toBe('semi_tbl');
    expect(tableNameFromFilename('orders.csv', new Set())).toBe('orders');
    expect(tableNameFromFilename('group.csv', new Set(['group_tbl']))).toBe('group_tbl_2');
  });

  it('keeps the keyword list in step with DuckDB', async () => {
    const instance = await DuckDBInstance.create(':memory:');
    const connection = await instance.connect();
    try {
      const reader = await connection.runAndReadAll(
        "SELECT DISTINCT keyword_name FROM duckdb_keywords() WHERE keyword_category IN ('reserved', 'type_function') ORDER BY 1",
      );
      const live = reader.getRowsJson().map((r) => String(r[0]));
      expect([...RESERVED_TABLE_NAMES].sort()).toEqual(live);
    } finally {
      connection.closeSync();
      instance.closeSync();
    }
  });
});
