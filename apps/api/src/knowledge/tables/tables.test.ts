import { createApp } from '../../../app';
import prisma from '../../shared/db/client';
import type { AddressInfo } from 'node:net';
import request from 'supertest';
import { authedAgent, registerFakeModels, signupTestUser, startFakeProvider, type FakeProvider } from '../../test-utils';
import { processKbIngest } from '../ingest/ingest.processor';
import { Prisma } from '@prisma/client';
import { runSandboxedSql, shutdownSqlPool, type SandboxTable } from './index';
import { sqlRunnerPids } from './sql-pool';
import { KnowledgeRepository } from '../knowledge.repository';
import { TablesService } from './tables.service';

const app = createApp();
let fake: FakeProvider;

beforeAll(async () => {
  fake = await startFakeProvider();
});
afterAll(async () => {
  await fake.close();
  await shutdownSqlPool();
  await prisma.$disconnect();
});

const ORDERS = 'id,customer_id,amount,placed_on\n1,10,19.5,2024-01-02\n2,11,5.25,2024-01-03\n3,10,40,2024-02-01\n';
const CUSTOMERS = 'id,name,city\n10,Alice,Lahore\n11,Bob,Karachi\n';

type Authed = Awaited<ReturnType<typeof authedAgent>>;

const csv = (name: string, text: string) => ({ buffer: Buffer.from(text, 'utf8'), filename: name, contentType: 'text/csv' });

async function tablesBase(a: Authed, name = 'Sales data') {
  const res = await a.agent.post('/api/v1/knowledge-bases').send({ kind: 'tables', name, description: 'Orders and customers' }).expect(201);
  return res.body.id as string;
}

function upload(a: Authed, kbId: string, files: Array<{ buffer: Buffer; filename: string; contentType: string }>) {
  let req = a.agent.post(`/api/v1/knowledge-bases/${kbId}/documents`);
  for (const f of files) req = req.attach('files', f.buffer, { filename: f.filename, contentType: f.contentType });
  return req;
}

describe('tables knowledge bases', () => {
  it('creates a tables base with no model, uploads CSVs as ready tables, pages rows and queries a join', async () => {
    const a = await authedAgent(app);
    const kbId = await tablesBase(a);

    const created = await a.agent.get(`/api/v1/knowledge-bases/${kbId}`).expect(200);
    expect(created.body).toMatchObject({ kind: 'tables', embeddingModelId: null, embeddingModel: null, dimensions: null });

    const up = await upload(a, kbId, [csv('Orders 2024.csv', ORDERS), csv('customers.csv', CUSTOMERS)]).expect(201);
    expect(up.body.data).toHaveLength(2);
    const [orders, customers] = up.body.data;
    expect(orders).toMatchObject({ status: 'ready', tableName: 'orders_2024', rowCount: 3, mimeType: 'text/csv', chunkCount: 0 });
    expect(orders.columns.map((c: { name: string }) => c.name)).toEqual(['id', 'customer_id', 'amount', 'placed_on']);
    expect(customers).toMatchObject({ status: 'ready', tableName: 'customers', rowCount: 2 });

    const stored = await prisma.knowledgeDocument.findUniqueOrThrow({ where: { id: orders.id } });
    expect(stored.text).toBe(ORDERS);
    expect(stored.indexedHash).toBe(stored.contentHash);
    expect(await prisma.knowledgeChunk.count({ where: { knowledgeBaseId: kbId } })).toBe(0);

    const page = await a.agent.get(`/api/v1/knowledge-bases/${kbId}/documents/${orders.id}/rows?limit=2&offset=1`).expect(200);
    expect(page.body.rows).toEqual([
      [2, 11, 5.25, '2024-01-03'],
      [3, 10, 40, '2024-02-01'],
    ]);
    expect(page.body).toMatchObject({ rowCount: 3, truncated: false });
    const first = await a.agent.get(`/api/v1/knowledge-bases/${kbId}/documents/${orders.id}/rows?limit=1`).expect(200);
    expect(first.body).toMatchObject({ rows: [[1, 10, 19.5, '2024-01-02']], truncated: true });
    await a.agent.get(`/api/v1/knowledge-bases/${kbId}/documents/${orders.id}/rows?limit=201`).expect(400);

    const joined = await a.agent
      .post(`/api/v1/knowledge-bases/${kbId}/query`)
      .send({ sql: 'SELECT c.name, sum(o.amount) AS total FROM orders_2024 o JOIN customers c ON c.id = o.customer_id GROUP BY c.name ORDER BY total DESC' })
      .expect(200);
    expect(joined.body.rows).toEqual([
      ['Alice', 59.5],
      ['Bob', 5.25],
    ]);
    const notSelect = await a.agent.post(`/api/v1/knowledge-bases/${kbId}/query`).send({ sql: 'DROP TABLE customers' }).expect(400);
    expect(notSelect.body.error.code).toBe('SQL_NOT_SELECT');

    // Deleting a table removes it from the query.
    await a.agent.delete(`/api/v1/knowledge-bases/${kbId}/documents/${customers.id}`).expect(204);
    const gone = await a.agent.post(`/api/v1/knowledge-bases/${kbId}/query`).send({ sql: 'SELECT * FROM customers' }).expect(400);
    expect(gone.body.error.code).toBe('SQL_ERROR');
    await a.agent.post(`/api/v1/knowledge-bases/${kbId}/query`).send({ sql: 'SELECT count(*) FROM orders_2024' }).expect(200);
  });

  it('lists and reads bases for a team that has a tables base next to a documents base', async () => {
    const a = await authedAgent(app);
    const models = await registerFakeModels(a.agent, fake);
    const docsId = (await a.agent.post('/api/v1/knowledge-bases').send({ name: 'Docs', embeddingModelId: models.embedModelId }).expect(201)).body.id;
    const tablesId = await tablesBase(a);

    const list = await a.agent.get('/api/v1/knowledge-bases').expect(200);
    const byId = new Map(list.body.data.map((b: { id: string }) => [b.id, b]));
    expect(byId.get(docsId)).toMatchObject({ kind: 'documents', embeddingModel: expect.any(String), dimensions: expect.any(Number) });
    expect(byId.get(tablesId)).toMatchObject({ kind: 'tables', embeddingModel: null, dimensions: null });
    await a.agent.get(`/api/v1/knowledge-bases/${tablesId}`).expect(200);
    await a.agent.get(`/api/v1/knowledge-bases/${docsId}`).expect(200);
  });

  it('refuses unsupported and unreadable files, and stores nothing when one file in a batch is bad', async () => {
    const a = await authedAgent(app);
    const models = await registerFakeModels(a.agent, fake);
    const kbId = await tablesBase(a);

    const pdf = await upload(a, kbId, [csv('a.pdf', '%PDF')]).expect(400);
    expect(pdf.body.error.message).toMatch(/\.csv/);
    const txt = await upload(a, kbId, [csv('a.txt', 'x')]).expect(400);
    expect(txt.body.error.message).toMatch(/\.csv/);
    const empty = await upload(a, kbId, [csv('empty.csv', '')]).expect(400);
    expect(empty.body.error.code).toBe('CSV_UNREADABLE');
    const mixed = await upload(a, kbId, [csv('good.csv', ORDERS), csv('bad.csv', '')]).expect(400);
    expect(mixed.body.error.code).toBe('CSV_UNREADABLE');
    expect(await prisma.knowledgeDocument.count({ where: { knowledgeBaseId: kbId } })).toBe(0);

    const pasted = await a.agent.post(`/api/v1/knowledge-bases/${kbId}/documents`).send({ filename: 'p.csv', text: ORDERS }).expect(400);
    expect(pasted.body.error.code).toBe('KB_KIND_MISMATCH');

    const docsId = (await a.agent.post('/api/v1/knowledge-bases').send({ name: 'Docs', embeddingModelId: models.embedModelId }).expect(201)).body.id;
    for (const name of ['t.csv', 't.xlsx']) {
      const res = await upload(a, docsId, [{ buffer: Buffer.from(ORDERS), filename: name, contentType: 'text/csv' }]).expect(400);
      expect(res.body.error.message).toMatch(/tables knowledge base/);
    }
    expect(await prisma.knowledgeDocument.count({ where: { knowledgeBaseId: docsId } })).toBe(0);
  });

  it('refuses a 21st file and more than 50 MB, storing nothing from the refused upload', async () => {
    const a = await authedAgent(app);
    const kbId = await tablesBase(a);
    const tiny = (n: number) => csv(`t${n}.csv`, 'a\n1\n');

    await upload(a, kbId, Array.from({ length: 19 }, (_, i) => tiny(i))).expect(201);
    const over = await upload(a, kbId, [tiny(100), tiny(101)]).expect(400);
    expect(over.body.error.code).toBe('KB_TABLES_LIMIT');
    expect(await prisma.knowledgeDocument.count({ where: { knowledgeBaseId: kbId } })).toBe(19);
    await upload(a, kbId, [tiny(102)]).expect(201);

    // 5 x 9.5 MB fits in 50 MB; a sixth would make 57 MB.
    const big = await tablesBase(a, 'Big');
    const sized = (name: string, bytes: number) => csv(name, 'id,txt\n' + ('1,' + 'x'.repeat(998) + '\n').repeat(Math.floor(bytes / 1000)));
    for (let i = 0; i < 5; i++) await upload(a, big, [sized(`big${i}.csv`, 9.5 * 1024 * 1024)]).expect(201);
    const refused = await upload(a, big, [sized('big5.csv', 9.5 * 1024 * 1024)]).expect(400);
    expect(refused.body.error.code).toBe('KB_TABLES_LIMIT');
    expect(await prisma.knowledgeDocument.count({ where: { knowledgeBaseId: big } })).toBe(5);
  }, 60_000);

  it('refuses documents-only routes on a tables base and tables-only routes on a documents base', async () => {
    const a = await authedAgent(app);
    const models = await registerFakeModels(a.agent, fake);
    const tablesId = await tablesBase(a);
    const doc = (await upload(a, tablesId, [csv('orders.csv', ORDERS)]).expect(201)).body.data[0];
    const docsId = (await a.agent.post('/api/v1/knowledge-bases').send({ name: 'Docs', embeddingModelId: models.embedModelId }).expect(201)).body.id;
    const note = (await a.agent.post(`/api/v1/knowledge-bases/${docsId}/documents`).send({ filename: 'n.md', text: 'hello world' }).expect(201)).body.data[0];
    const ghost = '00000000-0000-4000-8000-000000000000';
    const code = (res: { body: { error: { code: string } } }) => res.body.error.code;

    const base = `/api/v1/knowledge-bases/${tablesId}`;
    expect(code(await a.agent.post(`${base}/search`).send({ query: 'x' }).expect(400))).toBe('KB_KIND_MISMATCH');
    expect(code(await a.agent.get(`${base}/documents/${doc.id}/chunks`).expect(400))).toBe('KB_KIND_MISMATCH');
    expect(code(await a.agent.patch(`${base}/documents/${doc.id}/chunks/${ghost}`).send({ content: 'x' }).expect(400))).toBe('KB_KIND_MISMATCH');
    expect(code(await a.agent.delete(`${base}/documents/${doc.id}/chunks/${ghost}`).expect(400))).toBe('KB_KIND_MISMATCH');
    expect(code(await a.agent.patch(`${base}/documents/${doc.id}`).send({ text: 'a\n1\n' }).expect(400))).toBe('KB_KIND_MISMATCH');
    expect(code(await a.agent.post(`${base}/documents/${doc.id}/reprocess`).expect(400))).toBe('KB_KIND_MISMATCH');
    for (const body of [{ chunkSize: 300 }, { chunkOverlap: 10 }, { chunkStrategy: 'fixed' }, { embeddingModelId: models.embedModelId }]) {
      expect(code(await a.agent.patch(base).send(body).expect(400))).toBe('KB_KIND_MISMATCH');
    }
    await a.agent.patch(base).send({ description: 'Renamed text only' }).expect(200);
    const stored = await prisma.knowledgeDocument.findUniqueOrThrow({ where: { id: doc.id } });
    expect(stored.text).toBe(ORDERS);

    const docs = `/api/v1/knowledge-bases/${docsId}`;
    expect(code(await a.agent.get(`${docs}/documents/${note.id}/rows`).expect(400))).toBe('KB_KIND_MISMATCH');
    expect(code(await a.agent.post(`${docs}/query`).send({ sql: 'SELECT 1' }).expect(400))).toBe('KB_KIND_MISMATCH');
  });

  it('never ingests a tables-base document, even if a job for one arrives', async () => {
    const a = await authedAgent(app);
    const kbId = await tablesBase(a);
    const doc = (await upload(a, kbId, [csv('orders.csv', ORDERS)]).expect(201)).body.data[0];
    const before = await prisma.knowledgeDocument.findUniqueOrThrow({ where: { id: doc.id } });

    await processKbIngest({ teamId: a.teamId, documentId: doc.id });

    const after = await prisma.knowledgeDocument.findUniqueOrThrow({ where: { id: doc.id } });
    expect(after).toEqual(before);
  });

  it('answers another team with 404 on rows and query, and lets any member run a query', async () => {
    const a = await authedAgent(app);
    const b = await authedAgent(app);
    const kbId = await tablesBase(a);
    const doc = (await upload(a, kbId, [csv('orders.csv', ORDERS)]).expect(201)).body.data[0];

    await b.agent.get(`/api/v1/knowledge-bases/${kbId}/documents/${doc.id}/rows`).expect(404);
    await b.agent.post(`/api/v1/knowledge-bases/${kbId}/query`).send({ sql: 'SELECT * FROM orders' }).expect(404);
    await b.agent.post(`/api/v1/knowledge-bases/${kbId}/documents`).attach('files', Buffer.from(ORDERS), 'x.csv').expect(404);
    await a.agent.post(`/api/v1/knowledge-bases/${kbId}/query`).send({ sql: '' }).expect(400);
  });

  it('describes every table for the tool: columns, types, row counts and three sample rows, within 8000 characters', async () => {
    const a = await authedAgent(app);
    const kbId = await tablesBase(a);
    await upload(a, kbId, [csv('orders.csv', ORDERS), csv('customers.csv', CUSTOMERS)]).expect(201);
    const service = new TablesService();

    const text = await service.describeForTool(a.teamId, kbId);
    expect(text).toBe(
      [
        'Table orders (3 rows)',
        'Columns: id BIGINT, customer_id BIGINT, amount DOUBLE, placed_on DATE',
        'Sample rows:',
        '[1,10,19.5,"2024-01-02"]',
        '[2,11,5.25,"2024-01-03"]',
        '[3,10,40,"2024-02-01"]',
        '',
        'Table customers (2 rows)',
        'Columns: id BIGINT, name VARCHAR, city VARCHAR',
        'Sample rows:',
        '[10,"Alice","Lahore"]',
        '[11,"Bob","Karachi"]',
      ].join('\n'),
    );
    expect((await service.query(a.teamId, kbId, 'SELECT (SELECT count(*) FROM orders) AS o, (SELECT count(*) FROM customers) AS c')).rows).toEqual([[3, 2]]);

    // Wide tables push the description over the cap: sample rows go first, then it is cut.
    const wide = await tablesBase(a, 'Wide');
    const cols = Array.from({ length: 40 }, (_, i) => `column_number_${i}`);
    const row = cols.map((_, i) => `value${i}`).join(',');
    const files = Array.from({ length: 10 }, (_, i) => csv(`wide_${i}.csv`, `${cols.join(',')}\n${row}\n${row}\n${row}\n`));
    await upload(a, wide, files).expect(201);
    const capped = await service.describeForTool(a.teamId, wide);
    expect(capped.length).toBeLessThanOrEqual(8000);
    expect(capped).toContain('Table wide_0 (3 rows)');
    expect(capped).not.toContain('Sample rows:');
    // The cut ends on a whole line, never inside a column list.
    expect(capped.split('\n').pop()).toMatch(/(rows\)|VARCHAR)$/);
  });

  it('describes a table stored before sample rows existed with no sample rows and runs no SQL', async () => {
    const a = await authedAgent(app);
    const kbId = await tablesBase(a);
    const up = await upload(a, kbId, [csv('orders.csv', ORDERS)]).expect(201);
    await prisma.knowledgeDocument.update({ where: { id: up.body.data[0].id }, data: { sampleRows: Prisma.DbNull } });
    await shutdownSqlPool();
    const text = await new TablesService().describeForTool(a.teamId, kbId);
    expect(text).toBe(['Table orders (3 rows)', 'Columns: id BIGINT, customer_id BIGINT, amount DOUBLE, placed_on DATE', 'Sample rows:'].join('\n'));
    expect(sqlRunnerPids()).toEqual([]);
  });

  it('describes the tables for the tool without reading any table text (issue #890)', async () => {
    const a = await authedAgent(app);
    const kbId = await tablesBase(a);
    await upload(a, kbId, [csv('orders.csv', ORDERS), csv('customers.csv', CUSTOMERS)]).expect(201);
    const repo = new KnowledgeRepository();
    // Call-through spies on every repository read that returns a table's CSV text.
    const textReads = (['listTableDocuments', 'findDocument', 'findTableText'] as const).map((m) => jest.spyOn(repo, m));

    const text = await new TablesService(repo).describeForTool(a.teamId, kbId);
    expect(text).toContain('Table orders (3 rows)\nColumns: id BIGINT, customer_id BIGINT, amount DOUBLE, placed_on DATE\nSample rows:\n[1,10,19.5,"2024-01-02"]');
    expect(text).toContain('Table customers (2 rows)\nColumns: id BIGINT, name VARCHAR, city VARCHAR\nSample rows:\n[10,"Alice","Lahore"]');
    for (const spy of textReads) expect(spy).not.toHaveBeenCalled();

    // The read it uses returns the tables in upload order, and no `text` key at all.
    const meta = await repo.listTableMeta(kbId);
    expect(meta.map((m) => m.tableName)).toEqual(['orders', 'customers']);
    for (const m of meta) {
      expect(m).not.toHaveProperty('text');
      expect(Object.keys(m).sort()).toEqual(['columns', 'id', 'knowledgeBaseId', 'rowCount', 'sampleRows', 'tableName']);
    }
  });
});

describe('SQL requests waiting for a slot', () => {
  /** Holds the only slot until its 1.5 s deadline kills it. */
  const HEAVY = 'SELECT sum(a.range * b.range) FROM range(100000) a, range(100000) b';
  const filler: SandboxTable[] = [{ name: 't', csv: 'x\n1\n', columns: [{ name: 'x', type: 'BIGINT' }] }];
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

  afterEach(() => {
    delete process.env.SQL_MAX_CONCURRENCY;
    delete process.env.SQL_MAX_QUEUE;
  });

  it('holds no table text while queued: query, rows and a row edit read the CSV only once a slot is free', async () => {
    const a = await authedAgent(app);
    const kbId = await tablesBase(a);
    const doc = (await upload(a, kbId, [csv('orders.csv', ORDERS)]).expect(201)).body.data[0];
    const repo = new KnowledgeRepository();
    // Call-through spies on every repository read that returns a table's CSV text.
    const textReads = (['listTableDocuments', 'findDocument', 'findTableText'] as const)
      .filter((m) => typeof (repo as unknown as Record<string, unknown>)[m] === 'function')
      .map((m) => jest.spyOn(repo as unknown as Record<string, () => unknown>, m));
    const textReadCount = () => textReads.reduce((n, s) => n + s.mock.calls.length, 0);
    const service = new TablesService(repo);

    process.env.SQL_MAX_CONCURRENCY = '1';
    process.env.SQL_MAX_QUEUE = '6'; // room for this team's three requests to wait
    const slow = runSandboxedSql(a.teamId, filler, HEAVY, { timeoutMs: 1500 });
    const queued = Promise.all([
      service.query(a.teamId, kbId, 'SELECT count(*) AS n FROM orders'),
      service.rows(a.teamId, kbId, doc.id, 10, 0),
      service.editRow(a.teamId, kbId, doc.id, doc.contentHash, { op: 'add', values: { id: 4 } }),
    ] as const);
    await sleep(500);
    expect(textReadCount()).toBe(0);

    await expect(slow).rejects.toMatchObject({ code: 'SQL_TIMEOUT' });
    const [q, rows, edited] = await queued;
    expect([[3], [4]]).toContainEqual(q.rows[0]); // the edit may run first
    expect(rows.rowCount).toBeGreaterThanOrEqual(3);
    expect(edited.rowCount).toBe(4);
    expect(textReadCount()).toBeGreaterThan(0);
  });

  it('answers 503 SQL_BUSY at once when SQL_MAX_QUEUE requests are already waiting', async () => {
    const a = await authedAgent(app);
    const kbId = await tablesBase(a);
    await upload(a, kbId, [csv('orders.csv', ORDERS)]).expect(201);
    process.env.SQL_MAX_CONCURRENCY = '1';
    process.env.SQL_MAX_QUEUE = '1';

    const slow = runSandboxedSql(a.teamId, filler, HEAVY, { timeoutMs: 2000 });
    const waiting = a.agent.post(`/api/v1/knowledge-bases/${kbId}/query`).send({ sql: 'SELECT count(*) AS n FROM orders' }).then((r) => r);
    await sleep(300);

    const started = Date.now();
    const refused = await a.agent.post(`/api/v1/knowledge-bases/${kbId}/query`).send({ sql: 'SELECT 1' });
    expect(refused.status).toBe(503);
    expect(refused.body.error.code).toBe('SQL_BUSY');
    expect(Date.now() - started).toBeLessThan(1000);

    await expect(slow).rejects.toMatchObject({ code: 'SQL_TIMEOUT' });
    const served = await waiting;
    expect(served.status).toBe(200);
    expect(served.body.rows).toEqual([[3]]);
  });

  it('answers a burst of 40 queries from one team at the default settings, none refused as busy', async () => {
    // 4 slots answer a small query in about 120 ms each, so a burst this size takes a few
    // seconds. A 16-request queue refused 30 of these 40 at once.
    const ctx = await signupTestUser(app);
    const a = { agent: request.agent(app).set('Cookie', ctx.cookie), teamId: ctx.teamId } as unknown as Authed;
    const kbId = await tablesBase(a);
    await upload(a, kbId, [csv('orders.csv', ORDERS)]).expect(201);

    // One listening server for the whole burst: supertest would start one per request.
    const server = app.listen(0);
    try {
      const { port } = server.address() as AddressInfo;
      const burst = await Promise.all(
        Array.from({ length: 40 }, async () => {
          const res = await fetch(`http://127.0.0.1:${port}/api/v1/knowledge-bases/${kbId}/query`, {
            method: 'POST',
            headers: { cookie: ctx.cookie, 'content-type': 'application/json' },
            body: JSON.stringify({ sql: 'SELECT count(*) AS n FROM orders' }),
          });
          return { status: res.status, body: (await res.json()) as { rows?: unknown } };
        }),
      );
      expect(burst.map((r) => r.status).filter((s) => s !== 200)).toEqual([]);
      for (const r of burst) expect(r.body.rows).toEqual([[3]]);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  it('a team that asks for every slot does not lock another team out (issue #886)', async () => {
    const a = await authedAgent(app);
    const b = await authedAgent(app);
    const bKb = await tablesBase(b);
    await upload(b, bKb, [csv('orders.csv', ORDERS)]).expect(201);
    process.env.SQL_MAX_CONCURRENCY = '2'; // one slot per team

    // Team A asks for both slots; its heavy queries run until their 2 s deadline.
    let aSettled = false;
    const heavy = Promise.allSettled([
      runSandboxedSql(a.teamId, filler, HEAVY, { timeoutMs: 2000 }),
      runSandboxedSql(a.teamId, filler, HEAVY, { timeoutMs: 2000 }),
    ]).then((r) => {
      aSettled = true;
      return r;
    });
    await sleep(300);

    const res = await b.agent.post(`/api/v1/knowledge-bases/${bKb}/query`).send({ sql: 'SELECT count(*) AS n FROM orders' });
    expect(res.status).toBe(200);
    expect(res.body.rows).toEqual([[3]]);
    // Team B was served while team A's queries still held their slot, not after.
    expect(aSettled).toBe(false);
    for (const r of await heavy) expect(r).toMatchObject({ status: 'rejected', reason: { code: 'SQL_TIMEOUT' } });
  });

  it("answers 503 SQL_BUSY at once to a team past its share of the queue, and still queues another team's request", async () => {
    const a = await authedAgent(app);
    const b = await authedAgent(app);
    const aKb = await tablesBase(a);
    const bKb = await tablesBase(b);
    await upload(a, aKb, [csv('orders.csv', ORDERS)]).expect(201);
    await upload(b, bKb, [csv('orders.csv', ORDERS)]).expect(201);
    process.env.SQL_MAX_CONCURRENCY = '1';
    process.env.SQL_MAX_QUEUE = '2'; // one waiting request per team

    const slow = expect(runSandboxedSql(a.teamId, filler, HEAVY, { timeoutMs: 2000 })).rejects.toMatchObject({ code: 'SQL_TIMEOUT' });
    await sleep(200);
    const aWaiting = a.agent.post(`/api/v1/knowledge-bases/${aKb}/query`).send({ sql: 'SELECT count(*) AS n FROM orders' }).then((r) => r);
    await sleep(300);

    const started = Date.now();
    const refused = await a.agent.post(`/api/v1/knowledge-bases/${aKb}/query`).send({ sql: 'SELECT 1' });
    expect(refused.status).toBe(503);
    expect(refused.body.error.code).toBe('SQL_BUSY');
    expect(Date.now() - started).toBeLessThan(1000);

    const bServed = await b.agent.post(`/api/v1/knowledge-bases/${bKb}/query`).send({ sql: 'SELECT count(*) AS n FROM orders' });
    expect(bServed.status).toBe(200);
    expect(bServed.body.rows).toEqual([[3]]);

    await slow;
    expect((await aWaiting).status).toBe(200);
  });
});
