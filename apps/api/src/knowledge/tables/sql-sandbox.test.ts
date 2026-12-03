import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inspectCsv, runSandboxedSql, SqlError, type SandboxTable } from './index';
import { runPooledJob, shutdownSqlPool, sqlRunnerEnvKeys } from './sql-pool';
import { sweepStaleRunnerFolders } from './runner-folders';

const ORDERS_CSV = 'id,customer_id,amount,placed_on\n1,10,19.5,2024-01-02\n2,11,5.25,2024-01-03\n3,10,40,2024-02-01\n';
const CUSTOMERS_CSV = 'id,name,city\n10,Alice,Lahore\n11,Bob,Karachi\n';

/** The team every pooled job in this file runs for. */
const TEAM = 'sandbox-test-team';

/** Builds a table the way an upload would: inspect the CSV, keep its columns. */
async function table(name: string, csv: string): Promise<SandboxTable> {
  const { columns } = await inspectCsv(TEAM, csv);
  return { name, csv, columns };
}

/** Runs `work` and returns the SqlError it rejects with; fails the test if it resolves. */
async function sqlErrorOf(work: Promise<unknown>): Promise<SqlError> {
  try {
    await work;
  } catch (err) {
    if (err instanceof SqlError) return err;
    throw err;
  }
  throw new Error('expected a SqlError, but the call succeeded');
}

describe('runSandboxedSql', () => {
  let tables: SandboxTable[];

  beforeAll(async () => {
    tables = [await table('orders', ORDERS_CSV), await table('customers', CUSTOMERS_CSV)];
  });

  afterEach(() => {
    delete process.env.SQL_MAX_CONCURRENCY;
  });

  it('runs a query over two tables and can join them', async () => {
    const result = await runSandboxedSql(
      TEAM,
      tables,
      `SELECT c.name, sum(o.amount) AS total, count(*) AS n, min(o.placed_on) AS first_order
       FROM orders o JOIN customers c ON c.id = o.customer_id
       GROUP BY c.name ORDER BY total DESC`,
    );

    expect(result.columns.map((c) => c.name)).toEqual(['name', 'total', 'n', 'first_order']);
    expect(result.columns.find((c) => c.name === 'n')?.type).toBe('BIGINT');
    // BIGINT arrives as a plain number when safe; DATE as an ISO string; the inner ORDER BY holds.
    expect(result.rows).toEqual([
      ['Alice', 59.5, 2, '2024-01-02'],
      ['Bob', 5.25, 1, '2024-01-03'],
    ]);
    expect(result.rowCount).toBe(2);
    expect(result.truncated).toBe(false);
  });

  it('returns JSON-safe values: big integers as strings, timestamps as ISO strings, long text cut', async () => {
    const result = await runSandboxedSql(
      TEAM,
      tables,
      `SELECT 9007199254740993::BIGINT AS big, 12::HUGEINT AS small_huge,
              123456789012345678.5::DECIMAL(20,1) AS wide_dec, 12.5::DECIMAL(4,1) AS narrow_dec,
              TIMESTAMP '2024-01-02 03:04:05' AS ts, repeat('x', 900) AS long_text`,
    );
    const [row] = result.rows;
    expect(row).toEqual(['9007199254740993', 12, '123456789012345678.5', 12.5, '2024-01-02T03:04:05.000Z', 'x'.repeat(500)]);
    expect(() => JSON.stringify(result)).not.toThrow();
  });

  describe('cannot reach outside the loaded tables', () => {
    beforeAll(() => rmSync('/tmp/leak.csv', { force: true }));

    it.each([
      ["SELECT * FROM read_csv('/etc/passwd')", 'SQL_ERROR'],
      ["SELECT * FROM read_text('/etc/hostname')", 'SQL_ERROR'],
      ["ATTACH '/tmp/x.db' AS x", 'SQL_NOT_SELECT'],
      ["COPY orders TO '/tmp/leak.csv'", 'SQL_NOT_SELECT'],
      ['INSTALL httpfs', 'SQL_NOT_SELECT'],
      ['LOAD httpfs', 'SQL_NOT_SELECT'],
      ['SET enable_external_access = true', 'SQL_NOT_SELECT'],
      ['RESET enable_external_access', 'SQL_NOT_SELECT'],
      ["SELECT * FROM read_csv('https://example.com/a.csv')", 'SQL_ERROR'],
      ['PRAGMA database_list', 'SQL_NOT_SELECT'],
      ["SELECT 1; COPY orders TO '/tmp/leak.csv'", 'SQL_NOT_SELECT'],
      ['WITH x AS (SELECT * FROM no_such_table) SELECT * FROM x', 'SQL_ERROR'],
    ])('%s → %s', async (sql, code) => {
      const err = await sqlErrorOf(runSandboxedSql(TEAM, tables, sql));
      expect(err.code).toBe(code);
      expect(err.statusCode).toBe(400);
    });

    it('wrote nothing to disk', () => {
      expect(existsSync('/tmp/leak.csv')).toBe(false);
    });

    it('lets the model read duckdb_settings() without seeing anything from the host', async () => {
      const result = await runSandboxedSql(TEAM, tables, 'SELECT name, value FROM duckdb_settings()', { maxRows: 200 });
      const text = JSON.stringify(result.rows);
      const settings = new Map(result.rows.map((r) => [r[0], r[1]]));
      expect(settings.get('enable_external_access')).toBe('false');
      expect(settings.get('lock_configuration')).toBe('true');
      const leaked = Object.entries(process.env)
        .filter(([, value]) => value !== undefined && value.length >= 8 && text.includes(value))
        .map(([key]) => key);
      expect(leaked).toEqual([]);
      expect(text).not.toContain(process.env.HOME ?? '/nonexistent-home');
    });
  });

  describe('runs in a child process the parent can kill', () => {
    /** Runs `sql` and returns the error plus how much the parent's RSS rose meanwhile. */
    async function failureWithParentRss(sql: string, opts = {}): Promise<{ err: SqlError; riseMb: number; ms: number }> {
      const before = process.memoryUsage().rss;
      let peak = before;
      const poll = setInterval(() => {
        peak = Math.max(peak, process.memoryUsage().rss);
      }, 10);
      const started = Date.now();
      try {
        const err = await sqlErrorOf(runSandboxedSql(TEAM, tables, sql, opts));
        return { err, riseMb: (Math.max(peak, process.memoryUsage().rss) - before) / 1048576, ms: Date.now() - started };
      } finally {
        clearInterval(poll);
      }
    }

    it.each([
      ['SELECT len(range(150000000)) AS n'],
      ["SELECT length(repeat('x', 1000000000)) AS n"],
    ])('%s → SQL_TOO_LARGE, parent memory untouched', async (sql) => {
      const { err, riseMb } = await failureWithParentRss(sql);
      expect(err.code).toBe('SQL_TOO_LARGE');
      expect(err.statusCode).toBe(400);
      expect(err.message).toMatch(/memory limit/);
      expect(riseMb).toBeLessThan(50);
    });

    it('cuts 200 two-megabyte cells inside the runner, so they never reach the parent', async () => {
      const before = process.memoryUsage().rss;
      let peak = before;
      const poll = setInterval(() => {
        peak = Math.max(peak, process.memoryUsage().rss);
      }, 10);
      try {
        const result = await runSandboxedSql(TEAM, tables, "SELECT repeat('x', 2000000) AS a FROM range(200)");
        expect(result.rows).toHaveLength(200);
        expect(result.rows.every(([a]) => a === 'x'.repeat(500))).toBe(true);
      } finally {
        clearInterval(poll);
      }
      expect((Math.max(peak, process.memoryUsage().rss) - before) / 1048576).toBeLessThan(50);
    });

    it('stops at the deadline even when the time runs out between statements', async () => {
      const big = `id,name\n${Array.from({ length: 20 }, (_, i) => `${i},${'y'.repeat(4_000_000)}`).join('\n')}\n`;
      const heavy: SandboxTable[] = [{ name: 'big', csv: big, columns: [{ name: 'id', type: 'BIGINT' }, { name: 'name', type: 'VARCHAR' }] }];
      const started = Date.now();
      const err = await sqlErrorOf(
        runSandboxedSql(TEAM, heavy, 'SELECT sum(a.range * b.range) AS s FROM range(40000) a, range(40000) b', { timeoutMs: 10 }),
      );
      expect(err.code).toBe('SQL_TIMEOUT');
      expect(Date.now() - started).toBeLessThan(1500);
    });

    it('kills a statement DuckDB cannot interrupt, at the deadline', async () => {
      process.env.SQL_MEMORY_LIMIT = '64GB';
      try {
        const { err, ms } = await failureWithParentRss('SELECT len(range(150000000)) AS n', { timeoutMs: 1000 });
        expect(err.code).toBe('SQL_TIMEOUT');
        expect(ms).toBeLessThan(3000);
      } finally {
        delete process.env.SQL_MEMORY_LIMIT;
      }
    });

    it('recovers right after a kill', async () => {
      process.env.SQL_MAX_CONCURRENCY = '1';
      await sqlErrorOf(runSandboxedSql(TEAM, tables, 'SELECT sum(a.range * b.range) FROM range(100000) a, range(100000) b', { timeoutMs: 200 }));
      await expect(runSandboxedSql(TEAM, tables, 'SELECT count(*) AS n FROM orders')).resolves.toMatchObject({ rows: [[3]] });
    });

    it('gives the child no secrets from the parent environment', async () => {
      process.env.SQL_TEST_CANARY_API_KEY = 'test-canary-key';
      try {
        const keys = await sqlRunnerEnvKeys();
        expect(keys).not.toContain('DATABASE_URL');
        expect(keys).not.toContain('TEST_DATABASE_URL');
        expect(keys).not.toContain('SQL_TEST_CANARY_API_KEY');
        expect(keys).toEqual(expect.arrayContaining(['PATH', 'HOME', 'TZ']));
      } finally {
        delete process.env.SQL_TEST_CANARY_API_KEY;
      }
      const settings = await runSandboxedSql(TEAM, tables, "SELECT value FROM duckdb_settings() WHERE name = 'TimeZone'");
      expect(settings.rows).toEqual([['UTC']]);
    });
  });

  it('cuts text inside lists and structs, and caps the whole result', async () => {
    const nested = await runSandboxedSql(TEAM, tables, "SELECT [repeat('x', 3000)] AS l, {'a': repeat('y', 3000)} AS s, [1, 2] AS small");
    const [l, s, small] = nested.rows[0];
    expect(String(l).length).toBeLessThanOrEqual(500);
    expect(String(s).length).toBeLessThanOrEqual(500);
    expect(small).toEqual([1, 2]);

    const wide = await runSandboxedSql(TEAM, tables, `SELECT ${Array.from({ length: 40 }, (_, i) => `repeat('z', 2000) AS c${i}`).join(', ')} FROM range(200)`);
    expect(JSON.stringify(wide.rows).length).toBeLessThanOrEqual(2 * 1024 * 1024);
    expect(wide.rows.length).toBeLessThan(200);
    expect(wide.truncated).toBe(true);
    expect(wide.rowCount).toBe(200);
  });

  it('accepts a comment after the final semicolon', async () => {
    const result = await runSandboxedSql(TEAM, tables, 'SELECT count(*) AS n FROM orders;\n-- note about it\n/* and more */  ');
    expect(result.rows).toEqual([[3]]);
    const quoted = await runSandboxedSql(TEAM, tables, "SELECT '--;' AS a, 'it''s' AS b; -- trailing");
    expect(quoted.rows).toEqual([['--;', "it's"]]);
  });

  it("reports errors against the model's own SQL, not the wrapper", async () => {
    const err = await sqlErrorOf(runSandboxedSql(TEAM, tables, 'SELECT id,\n  nope\nFROM orders'));
    expect(err.code).toBe('SQL_ERROR');
    expect(err.message).toMatch(/nope/);
    expect(err.message).not.toMatch(/count\(\*\)::DOUBLE|AS q/);
    expect(err.message).toMatch(/LINE 2:\s+nope/);
  });

  it('accepts a trailing semicolon and a leading comment; refuses two statements', async () => {
    const ok = await runSandboxedSql(TEAM, tables, '-- top cities\nSELECT city FROM customers ORDER BY city;');
    expect(ok.rows).toEqual([['Karachi'], ['Lahore']]);

    const trailingComment = await runSandboxedSql(TEAM, tables, 'SELECT count(*) AS n FROM orders -- all of them');
    expect(trailingComment.rows).toEqual([[3]]);

    const two = await sqlErrorOf(runSandboxedSql(TEAM, tables, 'SELECT 1; SELECT 2'));
    expect(two.code).toBe('SQL_NOT_SELECT');
    expect(two.message).toMatch(/one SELECT/);

    const syntax = await sqlErrorOf(runSandboxedSql(TEAM, tables, 'SELEC city FROM customers'));
    expect(syntax.code).toBe('SQL_ERROR');
    expect(syntax.message).toMatch(/syntax error/);
  });

  it('shows the model no host path or API process id in any setting', async () => {
    const all = await runSandboxedSql(TEAM, tables, "SELECT name, value FROM duckdb_settings() WHERE value IS NOT NULL AND value <> ''");
    expect(all.rows.length).toBeGreaterThan(50);
    const one = await runSandboxedSql(TEAM, tables, "SELECT current_setting('extension_directory') AS e, current_setting('secret_directory') AS s");
    const leaks = [...all.rows, ...one.rows]
      .map((row) => row.join(' = '))
      .filter((line) => line.includes(tmpdir()) || line.includes('acx-sqlrun') || line.includes(String(process.pid)));
    expect(leaks).toEqual([]);
  });

  it('caps rows at 200 and reports the total', async () => {
    const csv = `n,label\n${Array.from({ length: 1000 }, (_, i) => `${i},row ${i}`).join('\n')}\n`;
    const big = [await table('numbers', csv)];

    const capped = await runSandboxedSql(TEAM, big, 'SELECT * FROM numbers ORDER BY n');
    expect(capped.rows).toHaveLength(200);
    expect(capped.rows[0]).toEqual([0, 'row 0']);
    expect(capped.truncated).toBe(true);
    expect(capped.rowCount).toBe(1000);

    const page = await runSandboxedSql(TEAM, big, 'SELECT n FROM numbers ORDER BY n', { maxRows: 50, offset: 950 });
    expect(page.rows).toHaveLength(50);
    expect(page.rows[0]).toEqual([950]);
    expect(page.truncated).toBe(false);
    expect(page.rowCount).toBe(1000);

    const asked = await runSandboxedSql(TEAM, big, 'SELECT n FROM numbers', { maxRows: 5000 });
    expect(asked.rows).toHaveLength(200);
  });

  it('times out a runaway query', async () => {
    const started = Date.now();
    const err = await sqlErrorOf(
      runSandboxedSql(TEAM, tables, 'SELECT sum(a.range * b.range) FROM range(100000) a, range(100000) b', { timeoutMs: 500 }),
    );
    expect(err.code).toBe('SQL_TIMEOUT');
    expect(err.statusCode).toBe(408);
    expect(Date.now() - started).toBeLessThan(5000);
  });

  it('queues past the concurrency limit', async () => {
    process.env.SQL_MAX_CONCURRENCY = '1';
    const finished: string[] = [];
    // The first call holds the only slot until it is interrupted.
    const slow = runSandboxedSql(TEAM, tables, 'SELECT sum(a.range * b.range) FROM range(100000) a, range(100000) b', {
      timeoutMs: 700,
    }).catch((err: unknown) => {
      finished.push('slow');
      throw err;
    });
    const fast = runSandboxedSql(TEAM, tables, 'SELECT count(*) AS n FROM orders').then((r) => {
      finished.push('fast');
      return r;
    });

    await expect(slow).rejects.toMatchObject({ code: 'SQL_TIMEOUT' });
    await expect(fast).resolves.toMatchObject({ rows: [[3]] });
    // The second call only ran once the first had let go of the slot.
    expect(finished).toEqual(['slow', 'fast']);
  });

  it('answers busy when no slot frees up in time', async () => {
    process.env.SQL_MAX_CONCURRENCY = '1';
    const slow = runSandboxedSql(TEAM, tables, 'SELECT sum(a.range * b.range) FROM range(100000) a, range(100000) b', {
      timeoutMs: 1500,
    });
    const err = await sqlErrorOf(runSandboxedSql(TEAM, tables, 'SELECT 1', { slotWaitMs: 300 }));
    expect(err.code).toBe('SQL_BUSY');
    expect(err.statusCode).toBe(503);
    await expect(slow).rejects.toMatchObject({ code: 'SQL_TIMEOUT' });
    // The slot is free again afterwards.
    await expect(runSandboxedSql(TEAM, tables, 'SELECT 1 AS one')).resolves.toMatchObject({ rows: [[1]] });
  });
});

describe('inspectCsv', () => {
  it('infers column names, types and the row count', async () => {
    const result = await inspectCsv(TEAM, ORDERS_CSV);
    expect(result).toEqual({
      columns: [
        { name: 'id', type: 'BIGINT' },
        { name: 'customer_id', type: 'BIGINT' },
        { name: 'amount', type: 'DOUBLE' },
        { name: 'placed_on', type: 'DATE' },
      ],
      rowCount: 3,
      sampleRows: [
        [1, 10, 19.5, '2024-01-02'],
        [2, 11, 5.25, '2024-01-03'],
        [3, 10, 40, '2024-02-01'],
      ],
    });
  });

  it('inspects awkward CSVs', async () => {
    const headerOnly = await inspectCsv(TEAM, 'a,b,c\n');
    expect(headerOnly.rowCount).toBe(0);
    expect(headerOnly.columns.map((c) => c.name)).toEqual(['a', 'b', 'c']);

    const bom = await inspectCsv(TEAM, '﻿city,pop\nLahore,13\n');
    expect(bom.columns.map((c) => c.name)).toEqual(['city', 'pop']);

    const dupes = await inspectCsv(TEAM, 'name,name,x\na,b,1\n');
    const names = dupes.columns.map((c) => c.name);
    expect(new Set(names).size).toBe(3);
    expect(names[0]).toBe('name');

    // A later row that breaks the type of the early rows widens the column, not the upload.
    const lateText = await inspectCsv(TEAM, `v\n${Array.from({ length: 30000 }, (_, i) => String(i)).join('\n')}\nN/A\n`);
    expect(lateText.columns).toEqual([{ name: 'v', type: 'VARCHAR' }]);
    expect(lateText.rowCount).toBe(30001);

    // The stored columns load the same CSV, BOM and duplicate headers included.
    const loaded = await runSandboxedSql(
      TEAM,
      [
        { name: 'b', csv: '﻿city,pop\nLahore,13\n', columns: bom.columns },
        { name: 'd', csv: 'name,name,x\na,b,1\n', columns: dupes.columns },
        { name: 'h', csv: 'a,b,c\n', columns: headerOnly.columns },
      ],
      `SELECT b.city, (SELECT count(*) FROM d) AS d_rows, (SELECT count(*) FROM h) AS h_rows FROM b`,
    );
    expect(loaded.rows).toEqual([['Lahore', 1, 0]]);
  });

  it('loads a semicolon-separated CSV with the stored columns', async () => {
    const csv = 'id;label\n1;one\n2;two\n';
    const loaded = await runSandboxedSql(TEAM, [await table('pairs', csv)], 'SELECT label FROM pairs WHERE id = 2');
    expect(loaded.rows).toEqual([['two']]);
  });

  it.each([
    ['garbage binary', Buffer.from(Array.from({ length: 4000 }, (_, i) => (i * 7919 + 13) % 256)).toString('latin1')],
    ['an empty file', ''],
    ['only whitespace', '  \n\n'],
  ])('refuses %s with CSV_UNREADABLE', async (_label, csv) => {
    const err = await sqlErrorOf(inspectCsv(TEAM, csv));
    expect(err.code).toBe('CSV_UNREADABLE');
    expect(err.statusCode).toBe(400);
    // DuckDB's reason, with no scratch path in it.
    expect(err.message).not.toMatch(/acx-sql-/);
  });
});

describe('round-2 hardening', () => {
  const tables: SandboxTable[] = [{ name: 'orders', csv: 'id\n1\n2\n', columns: [{ name: 'id', type: 'BIGINT' }] }];
  const FIXTURE = join(__dirname, '__fixtures__', 'pool-parent.ts');
  const nodeArgs = (mode: string): string[] => ['--require', require.resolve('tsx/cjs'), FIXTURE, mode];
  const alive = (pid: number): boolean => existsSync(`/proc/${pid}`) && !/State:\s+Z/.test(readStatus(pid));
  const readStatus = (pid: number): string => {
    try {
      return require('node:fs').readFileSync(`/proc/${pid}/status`, 'utf8') as string;
    } catch {
      return '';
    }
  };

  it('keeps big integers and wide decimals inside nested values exact', async () => {
    const result = await runSandboxedSql(
      TEAM,
      tables,
      `SELECT [9007199254740993::BIGINT, 7] AS l,
              {'d': 123456789012345678901234.5::DECIMAL(38,1), 'f': 0.30000000000000004::DOUBLE, 'i': 12.50::DECIMAL(10,2), 'n': 42} AS s`,
    );
    expect(result.rows[0]).toEqual([
      ['9007199254740993', 7],
      { d: '123456789012345678901234.5', f: 0.30000000000000004, i: 12.5, n: 42 },
    ]);
  });

  it('caps error text before it crosses to the parent', async () => {
    const before = process.memoryUsage().rss;
    const err = await sqlErrorOf(runSandboxedSql(TEAM, tables, "SELECT error(repeat('x', 3000000))"));
    expect(err.code).toBe('SQL_ERROR');
    expect(err.message.length).toBeLessThanOrEqual(2100);
    expect(err.message).toMatch(/… \(truncated\)$/);

    // The reviewer's 15 MB probe: the runner may also pass its memory ceiling first; either
    // way, nothing large reaches the parent.
    const huge = await sqlErrorOf(runSandboxedSql(TEAM, tables, "SELECT error(repeat('x', 15000000))"));
    expect(['SQL_ERROR', 'SQL_TOO_LARGE']).toContain(huge.code);
    expect(huge.message.length).toBeLessThanOrEqual(2100);
    expect((process.memoryUsage().rss - before) / 1048576).toBeLessThan(50);
  });

  it('cuts very long column names', async () => {
    const result = await runSandboxedSql(TEAM, tables, `SELECT 1 AS "${'n'.repeat(3000)}"`);
    expect(result.columns[0].name.length).toBeLessThanOrEqual(500);
  });

  it('drops an answer over the IPC cap in the parent', async () => {
    const err = await sqlErrorOf(runPooledJob(() => ({ kind: 'echo', chars: 6_000_000 }), { teamId: TEAM, timeoutMs: 10_000, slotWaitMs: 10_000 }));
    expect(err.code).toBe('SQL_ERROR');
    expect(err.message).toMatch(/too large/);
    await expect(runSandboxedSql(TEAM, tables, 'SELECT count(*) AS n FROM orders')).resolves.toMatchObject({ rows: [[2]] });
  });

  it('reads dollar-quote tags with digits and leaves an unterminated comment to DuckDB', async () => {
    const dollar = await runSandboxedSql(TEAM, tables, 'SELECT $a1$;--$a1$ AS s;');
    expect(dollar.rows).toEqual([[';--']]);
    const open = await sqlErrorOf(runSandboxedSql(TEAM, tables, 'SELECT 1 /* /* */ AS x'));
    expect(open.code).toBe('SQL_ERROR');
  });

  it('sweeps runner folders whose API process is gone, and keeps live ones', async () => {
    const dead = spawnSync(process.execPath, ['-e', '0']).pid as number;
    const stale = join(tmpdir(), `acx-sqlrun-${dead}-test01`);
    const mine = join(tmpdir(), `acx-sqlrun-${process.pid}-test02`);
    for (const dir of [stale, mine]) {
      mkdirSync(join(dir, 'job-x'), { recursive: true });
      writeFileSync(join(dir, 'job-x', '0.csv'), 'id\n1\n');
    }
    try {
      await sweepStaleRunnerFolders();
      expect(existsSync(stale)).toBe(false);
      expect(existsSync(mine)).toBe(true);
    } finally {
      rmSync(stale, { recursive: true, force: true });
      rmSync(mine, { recursive: true, force: true });
    }
  });

  it('a runner does not outlive an API process killed mid-query, and leaves no CSV behind', async () => {
    const parent = spawn(process.execPath, nodeArgs('orphan'), { stdio: ['ignore', 'pipe', 'inherit'] });
    let out = '';
    const pids = await new Promise<{ runners: number[]; parent: number }>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`fixture printed no pids: ${out}`)), 20_000);
      parent.stdout.on('data', (chunk: Buffer) => {
        out += chunk.toString();
        const r = /RUNNERS ([\d,]+)\nPARENT (\d+)/.exec(out);
        if (r) {
          clearTimeout(timer);
          resolve({ runners: r[1].split(',').map(Number), parent: Number(r[2]) });
        }
      });
    });
    expect(pids.runners.length).toBe(1);
    const runner = pids.runners[0];
    expect(alive(runner)).toBe(true);
    const root = readdirSync(tmpdir()).find((d) => d.startsWith(`acx-sqlrun-${pids.parent}-`));
    expect(root).toBeDefined();
    const csvLeft = (): string[] =>
      root && existsSync(join(tmpdir(), root))
        ? readdirSync(join(tmpdir(), root), { recursive: true }).map(String).filter((f) => f.endsWith('.csv'))
        : [];
    // Loaded into DuckDB, the tenant's CSV is already off the disk.
    expect(csvLeft()).toEqual([]);

    parent.kill('SIGKILL');
    const killedAt = Date.now();
    while (alive(runner) && Date.now() - killedAt < 5000) await new Promise((r) => setTimeout(r, 50));
    expect(alive(runner)).toBe(false);
    expect(Date.now() - killedAt).toBeLessThan(2000);

    await sweepStaleRunnerFolders();
    expect(existsSync(join(tmpdir(), root as string))).toBe(false);
  });

  const foldersOf = (pid: number): string[] => readdirSync(tmpdir()).filter((d) => d.startsWith(`acx-sqlrun-${pid}-`));

  it('shutdownSqlPool resolves when nothing else holds the event loop', () => {
    const run = spawnSync(process.execPath, nodeArgs('shutdown'), { encoding: 'utf8', timeout: 30_000 });
    expect(run.stdout).toContain('SHUTDOWN_DONE');
    expect(run.status).toBe(0);
    expect(foldersOf(run.pid as number)).toEqual([]);
  });

  it('an API process that just ends leaves no runner folder behind', () => {
    const run = spawnSync(process.execPath, nodeArgs('exit'), { encoding: 'utf8', timeout: 30_000 });
    expect(run.stdout).toContain('QUERY_DONE');
    expect(run.status).toBe(0);
    expect(foldersOf(run.pid as number)).toEqual([]);
  });
});

afterAll(async () => {
  await shutdownSqlPool();
});
